'use strict';

const crypto = require('node:crypto');
const logger = require('./logger');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function keyFingerprint(apiKey) {
  return crypto.createHash('sha256').update(String(apiKey || '')).digest('hex').slice(0, 8);
}

/**
 * Shared priority rate limiter: one bucket per API key.
 * Enforces max `requestsPerMinute` across polling and writes.
 * Priority queues: high (writes, live chats, eval) always dequeue before low (background polling).
 */
class PriorityRateLimiter {
  constructor(requestsPerMinute = 30) {
    this.requestsPerMinute = Math.max(1, requestsPerMinute);
    this.windowMs = 60_000;
    this.buckets = new Map(); // apiKey -> { timestamps: [], high: [], low: [], timer: null, running: false }
  }

  _getBucket(apiKey) {
    const id = keyFingerprint(apiKey);
    if (!this.buckets.has(id)) {
      this.buckets.set(id, { timestamps: [], high: [], low: [], timer: null, running: false, pausedUntil: 0 });
    }
    return this.buckets.get(id);
  }

  pauseKey(apiKey, ms) {
    const b = this._getBucket(apiKey);
    const until = Date.now() + Math.max(0, ms);
    if (until > b.pausedUntil) b.pausedUntil = until;
  }

  schedule(apiKey, fn, priority = 'high') {
    const b = this._getBucket(apiKey);
    return new Promise((resolve, reject) => {
      const task = { fn, resolve, reject };
      if (priority === 'low') {
        b.low.push(task);
      } else {
        b.high.push(task);
      }
      this._drain(b);
    });
  }

  _drain(b) {
    if (b.running) return;
    b.running = true;

    const step = () => {
      if (b.high.length === 0 && b.low.length === 0) {
        b.running = false;
        return;
      }

      const now = Date.now();
      if (b.pausedUntil > now) {
        b.timer = setTimeout(step, Math.min(b.pausedUntil - now, 500));
        return;
      }

      // Prune timestamps outside the 60s rolling window
      const cutoff = now - this.windowMs;
      while (b.timestamps.length && b.timestamps[0] <= cutoff) {
        b.timestamps.shift();
      }

      // Background polling may not use the last third of the window, so live chats never wait a minute.
      const limit = b.high.length
        ? this.requestsPerMinute
        : Math.max(1, this.requestsPerMinute - Math.floor(this.requestsPerMinute / 3));
      if (b.timestamps.length >= limit) {
        const oldest = b.timestamps[b.timestamps.length - limit];
        const waitMs = Math.max(50, oldest + this.windowMs - now + 20);
        b.timer = setTimeout(step, Math.min(waitMs, 500));
        return;
      }

      // Always serve high-priority (writes & live chats) before low-priority (background polling)
      const task = b.high.length ? b.high.shift() : b.low.shift();
      b.timestamps.push(Date.now());

      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          // Immediately schedule next item
          setImmediate(step);
        });
    };

    step();
  }
}

class TmsClient {
  constructor(opts = {}) {
    this.baseUrl = (opts.baseUrl || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/+$/, '');
    this.defaultApiKey = opts.apiKey || '';
    this.db = opts.db || null;
    this.fetchImpl = opts.fetchImpl || global.fetch;
    this.timeoutMs = opts.timeoutMs || 10_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseBackoffMs = opts.baseBackoffMs ?? 300;
    this.rateLimiter = opts.rateLimiter || new PriorityRateLimiter(opts.rateLimitPerMin || 30);
    this.sleepImpl = opts.sleepImpl || sleep;
  }

  _resolveKey(apiKey) {
    const k = apiKey || this.defaultApiKey;
    if (!k) throw new Error('TMS API key is required');
    return k;
  }

  async _rawRequest({ method, path, body, apiKey, idempotencyKey, priority = 'high', alreadyApplied = null }) {
    const key = this._resolveKey(apiKey);
    const url = `${this.baseUrl}${path}`;
    const headers = {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    const doAttempt = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        const text = await res.text();
        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = { raw: text };
          }
        }
        return { status: res.status, headers: res.headers, data };
      } finally {
        clearTimeout(timer);
      }
    };

    let lastErr = null;
    let mayHaveApplied = false; // a 5xx or lost response does not say whether the write happened
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      // Look before sending the same write again, in case the courier ignores Idempotency-Key
      if (mayHaveApplied && alreadyApplied) {
        const snap = await alreadyApplied().catch(() => null);
        if (snap) return { ...snap, _reconciled: true };
      }
      try {
        const result = await this.rateLimiter.schedule(key, doAttempt, priority);

        if (result.status === 429) {
          const retryAfterRaw = result.headers && typeof result.headers.get === 'function'
            ? result.headers.get('retry-after')
            : null;
          const retrySec = Number.parseFloat(retryAfterRaw || '');
          const waitMs = Number.isFinite(retrySec)
            ? Math.max(200, retrySec * 1000)
            : this.baseBackoffMs * Math.pow(2, attempt);
          this.rateLimiter.pauseKey(key, waitMs);
          logger.warn('TMS 429 rate limited', { method, path, attempt, waitMs, keyId: keyFingerprint(key) });
          if (attempt < this.maxRetries) {
            await this.sleepImpl(waitMs);
            continue;
          }
          const err = new Error(`TMS rate limited (429) on ${method} ${path}`);
          err.status = 429;
          throw err;
        }

        if (result.status >= 500) {
          mayHaveApplied = true;
          const waitMs = this.baseBackoffMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
          logger.warn('TMS 5xx response, retrying', { method, path, status: result.status, attempt, waitMs });
          if (attempt < this.maxRetries) {
            await this.sleepImpl(waitMs);
            continue;
          }
          const err = new Error(`TMS server error (${result.status}) on ${method} ${path}`);
          err.status = result.status;
          err.data = result.data;
          throw err;
        }

        if (result.status >= 400) {
          const err = new Error(`TMS client error (${result.status}) on ${method} ${path}`);
          err.status = result.status;
          err.data = result.data;
          throw err;
        }

        return result.data;
      } catch (err) {
        lastErr = err;
        if (!err?.status) mayHaveApplied = true;
        // Do not retry deterministic 4xx errors (other than 429 which is handled above)
        if (err && err.status >= 400 && err.status < 500 && err.status !== 429) {
          throw err;
        }
        if (attempt < this.maxRetries) {
          const waitMs = this.baseBackoffMs * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
          const isTimeout = err && (err.name === 'AbortError' || /timeout/i.test(err.message));
          logger.warn('TMS request error, retrying', { method, path, attempt, isTimeout, err: err.message });
          await this.sleepImpl(waitMs);
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error(`TMS request failed on ${method} ${path}`);
  }

  async getNdrPage({ status = 'open', page = 1, perPage = 50, awb = null, apiKey = null, priority = 'low' } = {}) {
    const params = new URLSearchParams();
    if (awb) {
      params.set('awb', awb);
    } else {
      if (status) params.set('status', status);
      params.set('page', String(page));
      params.set('per_page', String(Math.min(50, perPage)));
    }
    return this._rawRequest({
      method: 'GET',
      path: `/v1/ndr?${params.toString()}`,
      apiKey,
      priority,
    });
  }

  async getNdrByAwb(awb, { apiKey = null, priority = 'high' } = {}) {
    const res = await this.getNdrPage({ awb, status: null, apiKey, priority });
    const list = Array.isArray(res?.data) ? res.data : [];
    return list.find((item) => item.awb === awb) || list[0] || null;
  }

  async pollAllOpenNdrs({ apiKey = null, maxPages = 100, onPage = null } = {}) {
    let page = 1;
    let totalFetched = 0;
    const all = [];
    while (page <= maxPages) {
      const res = await this.getNdrPage({ status: 'open', page, perPage: 50, apiKey, priority: 'low' });
      const items = Array.isArray(res?.data) ? res.data : [];
      totalFetched += items.length;
      if (onPage) await onPage(items, page);
      else all.push(...items);
      if (!res?.next_page || items.length === 0) break;
      page = res.next_page;
    }
    return onPage ? { totalFetched, pages: page } : all;
  }

  async getShipment(awb, { apiKey = null, priority = 'high' } = {}) {
    return this._rawRequest({
      method: 'GET',
      path: `/v1/shipments/${encodeURIComponent(awb)}`,
      apiKey,
      priority,
    });
  }

  async checkPincode(pincode, { apiKey = null, priority = 'high' } = {}) {
    const clean = String(pincode || '').trim();
    return this._rawRequest({
      method: 'GET',
      path: `/v1/pincodes/${encodeURIComponent(clean)}`,
      apiKey,
      priority,
    });
  }

  async registerWebhook(url, { apiKey = null } = {}) {
    return this._rawRequest({
      method: 'POST',
      path: '/v1/webhooks',
      body: { url },
      apiKey,
      priority: 'high',
    });
  }

  async createSandboxNdr({ reason_code, language = null, customer_name = 'Test Customer' }, { apiKey = null } = {}) {
    return this._rawRequest({
      method: 'POST',
      path: '/v1/sandbox/ndr',
      body: { reason_code, language, customer_name },
      apiKey,
      priority: 'high',
    });
  }

  /**
   * Reliable idempotent write:
   * 1. Persist Idempotency-Key BEFORE sending.
   * 2. If already succeeded for the exact same key, return stored response without double-sending.
   * 3. Send POST with Idempotency-Key header and exponential backoff retries on 5xx/timeout/429.
   * 4. If final attempt fails ambiguously (timeout/network/5xx), verify actual shipment state via GET
   *    to catch lost write responses so we NEVER create a second booking.
   */
  async _idempotentWrite({ ndrId, awb, conversationId = null, action, path, body, apiKey = null, verifyApplied = null }) {
    let idemKey = null;
    if (this.db) {
      idemKey = this.db.createIdempotencyKey({ ndrId, awb, action, payload: body });
      const rec = this.db.getIdempotencyRecord(idemKey);
      if (rec && rec.status === 'succeeded' && rec.response_json) {
        const cached = JSON.parse(rec.response_json);
        this.db.addTimeline({
          ndrId,
          awb,
          conversationId,
          eventType: 'TMS_WRITE_DEDUPED',
          detail: `${action} already succeeded (idempotent replay)`,
          sentToCourier: true,
          meta: { idempotency_key: idemKey },
        });
        return { data: cached, idempotencyKey: idemKey, deduped: true };
      }
      this.db.markIdempotencyAttempt(idemKey);
    } else {
      const hash = crypto.createHash('sha256').update(JSON.stringify({ ndrId, action, body })).digest('hex').slice(0, 16);
      idemKey = `${ndrId}:${action}:${hash}`;
    }

    const alreadyApplied = typeof verifyApplied === 'function'
      ? async () => {
        const snap = await this.getShipment(awb, { apiKey, priority: 'high' });
        return verifyApplied(snap) ? snap : null;
      }
      : null;

    try {
      const data = await this._rawRequest({
        method: 'POST',
        path,
        body,
        apiKey,
        idempotencyKey: idemKey,
        priority: 'high',
        alreadyApplied,
      });
      const reconciled = Boolean(data?._reconciled);
      if (reconciled) delete data._reconciled;
      if (this.db) {
        this.db.completeIdempotencyKey(idemKey, data);
        this.db.updateShipmentSnapshot(awb, data);
        this.db.addTimeline({
          ndrId,
          awb,
          conversationId,
          eventType: `TMS_${action.toUpperCase()}_${reconciled ? 'RECONCILED' : 'OK'}`,
          detail: reconciled ? `${action} confirmed on TMS after lost write response` : `${action} written to TMS`,
          sentToCourier: true,
          meta: { idempotency_key: idemKey },
        });
      }
      return { data, idempotencyKey: idemKey, deduped: false, reconciled };
    } catch (err) {
      // Lost response recovery: check TMS state before declaring failure
      if (typeof verifyApplied === 'function') {
        try {
          const snap = await this.getShipment(awb, { apiKey, priority: 'high' });
          if (verifyApplied(snap)) {
            if (this.db) {
              this.db.completeIdempotencyKey(idemKey, snap);
              this.db.updateShipmentSnapshot(awb, snap);
              this.db.addTimeline({
                ndrId,
                awb,
                conversationId,
                eventType: `TMS_${action.toUpperCase()}_RECONCILED`,
                detail: `${action} confirmed on TMS after lost write response`,
                sentToCourier: true,
                meta: { idempotency_key: idemKey },
              });
            }
            return { data: snap, idempotencyKey: idemKey, reconciled: true };
          }
        } catch (verifyErr) {
          logger.warn('Lost-write reconciliation check failed', { awb, action, err: verifyErr.message });
        }
      }

      if (this.db) {
        this.db.failIdempotencyKey(idemKey, err.message);
        this.db.addTimeline({
          ndrId,
          awb,
          conversationId,
          eventType: `TMS_${action.toUpperCase()}_FAILED`,
          detail: err.message,
          sentToCourier: false,
          meta: { idempotency_key: idemKey, status: err.status || null },
        });
      }
      throw err;
    }
  }

  /**
   * Schedule reattempt after checking existing shipment booking to prevent accidental double-booking.
   */
  async scheduleReattempt({ ndrId, awb, conversationId = null, date, slot, note = '', apiKey = null }) {
    // Check current shipment state first
    let current = null;
    try {
      current = await this.getShipment(awb, { apiKey, priority: 'high' });
      if (current?.next_attempt && current.next_attempt.date === date && current.next_attempt.slot === slot) {
        if (this.db) {
          this.db.updateShipmentSnapshot(awb, current);
          this.db.addTimeline({
            ndrId,
            awb,
            conversationId,
            eventType: 'TMS_REATTEMPT_ALREADY_BOOKED',
            detail: `Already booked for ${date} ${slot}; skipped duplicate write`,
            sentToCourier: true,
          });
        }
        return { data: current, alreadyBooked: true };
      }
    } catch (err) {
      logger.warn('Pre-check getShipment failed before reattempt', { awb, err: err.message });
    }

    const body = { date, slot, note: note || 'Rescheduled via NDR Saathi' };
    return this._idempotentWrite({
      ndrId,
      awb,
      conversationId,
      action: 'reattempt',
      path: `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      body,
      apiKey,
      verifyApplied: (snap) =>
        Boolean(snap?.next_attempt && snap.next_attempt.date === date && snap.next_attempt.slot === slot),
    });
  }

  async updateAddress({ ndrId, awb, conversationId = null, line1, landmark = '', city = '', pincode, apiKey = null }) {
    const body = { line1, landmark, city, pincode: String(pincode).trim() };
    return this._idempotentWrite({
      ndrId,
      awb,
      conversationId,
      action: 'address_update',
      path: `/v1/shipments/${encodeURIComponent(awb)}/address`,
      body,
      apiKey,
      verifyApplied: (snap) =>
        Boolean(snap?.address && snap.address.pincode === String(pincode).trim() && snap.address.line1 === line1),
    });
  }

  async switchToPrepaid({ ndrId, awb, conversationId = null, apiKey = null }) {
    const body = { mode: 'prepaid' };
    return this._idempotentWrite({
      ndrId,
      awb,
      conversationId,
      action: 'prepaid',
      path: `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      body,
      apiKey,
      verifyApplied: (snap) =>
        Boolean(snap?.payment_mode === 'PREPAID_PENDING' || snap?.payment_mode === 'PREPAID' || snap?.payment_link),
    });
  }

  async confirmRto({ ndrId, awb, conversationId = null, reason = 'Customer refused', apiKey = null }) {
    const body = { reason };
    return this._idempotentWrite({
      ndrId,
      awb,
      conversationId,
      action: 'rto',
      path: `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      body,
      apiKey,
      verifyApplied: (snap) => snap?.status === 'RTO_CONFIRMED',
    });
  }

  async optOut({ ndrId, awb, conversationId = null, apiKey = null }) {
    return this._idempotentWrite({
      ndrId,
      awb,
      conversationId,
      action: 'opt_out',
      path: `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      body: {},
      apiKey,
      verifyApplied: (snap) => snap?.opted_out === true,
    });
  }
}

module.exports = { TmsClient, PriorityRateLimiter, keyFingerprint };
