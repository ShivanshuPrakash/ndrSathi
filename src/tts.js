'use strict';

/**
 * Gemini text-to-speech for the demo call. Returns base64 WAV, or null so the browser voice is used.
 * Callers must never pass addresses or other personal data.
 */
const logger = require('./logger');

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function createTts({ apiKey, model, voice, fetchImpl = global.fetch, timeoutMs = 12000 }) {
  const cache = new Map(); // text -> promise, so a line prepared while ringing is not requested twice

  async function request(text) {
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        model,
        input: [{ type: 'user_input', content: [{ type: 'text', text, annotations: [{ type: 'speech_metadata', style: 'warm, clear and unhurried phone agent' }] }] }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice }] },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const parts = (data.steps || []).filter((s) => s.type === 'model_output').flatMap((s) => s.content || []).filter((c) => c.type === 'audio');
    if (!parts.length || !parts.at(-1).data) throw new Error('no audio in response');
    return parts.at(-1).data;
  }

  function speak(text) {
    if (!apiKey || !text) return Promise.resolve(null);
    if (!cache.has(text)) {
      if (cache.size >= 100) cache.delete(cache.keys().next().value);
      cache.set(text, request(text).catch((err) => {
        cache.delete(text);
        logger.warn('Gemini voice unavailable, using browser voice', { err: err.message });
        return null;
      }));
    }
    return cache.get(text);
  }

  return { speak };
}

module.exports = { createTts };
