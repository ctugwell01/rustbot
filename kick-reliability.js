'use strict';

// Kick sends some chat events on both Pusher and its signed webhook.
// De-duplicate by Kick's stable message ID, never by message text: people
// legitimately post the same words and must each be processed.
function createKickMessageDeduper({ now = Date.now, windowMs = 10 * 60 * 1000, maxEntries = 5000 } = {}) {
  const seen = new Map();
  return {
    shouldProcess(messageId) {
      const id = String(messageId || '').trim();
      if (!id || id.length > 128) return true; // No reliable ID: do not lose chat.
      const time = now();
      const previous = seen.get(id);
      if (previous !== undefined && time - previous < windowMs) return false;
      seen.delete(id);
      seen.set(id, time); // Reserve synchronously before any async processing.
      // Bounded memory even on a very active channel.
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return true;
    },
  };
}

const SAFE_KIND = /^[a-z0-9-]{1,45}$/i;

function createKickHealthMonitor({
  notify,
  now = Date.now,
  alertCooldownMs = 30 * 60 * 1000,
  disconnectGraceMs = 2 * 60 * 1000,
  aiFailureThreshold = 3,
} = {}) {
  if (typeof notify !== 'function') throw new Error('notify callback is required');
  const alertedAt = new Map();
  let disconnectedAt = null;
  let hasConnected = false;
  let disconnectAlerted = false;
  let consecutiveAIFailures = 0;

  // Never include raw API responses, access tokens, or viewer message text
  // in staff alerts. Known, deliberately authored messages only.
  async function alert(kind, message, force = false) {
    if (!SAFE_KIND.test(kind)) return false;
    const time = now();
    const last = alertedAt.get(kind);
    if (!force && last !== undefined && time - last < alertCooldownMs) return false;
    try {
      const delivered = await notify({ kind, message: String(message || '').slice(0, 450) });
      if (!delivered) return false; // A disconnected Discord bot may retry later.
      alertedAt.set(kind, time);
      if (alertedAt.size > 100) alertedAt.delete(alertedAt.keys().next().value);
      return true;
    } catch (error) {
      console.warn('Kick health alert could not be delivered:', error.message);
      return false;
    }
  }

  function connectionState(state) {
    const time = now();
    if (state === 'connected') {
      const recovered = disconnectAlerted;
      hasConnected = true;
      disconnectedAt = null;
      disconnectAlerted = false;
      if (recovered) {
        void alert('kick-connection-restored',
          'Kick Pusher connection restored. Check that messages are arriving normally.');
      }
      return;
    }
    if (hasConnected && disconnectedAt === null) disconnectedAt = time;
  }

  async function checkConnection() {
    if (!hasConnected || disconnectedAt === null) return false;
    if (now() - disconnectedAt < disconnectGraceMs) return false;
    const delivered = await alert('kick-connection-down',
      'Kick Pusher has been disconnected for at least two minutes. Chat and live events may be missed; reconnect is being attempted.');
    if (delivered) disconnectAlerted = true;
    return delivered;
  }

  async function failure(kind, message) {
    return alert(kind, message);
  }

  async function aiFailure() {
    consecutiveAIFailures++;
    if (consecutiveAIFailures < aiFailureThreshold) return false;
    return alert('kick-ai-failing',
      'SheepSync has failed to generate three consecutive Kick AI replies. Check Groq and the Railway service logs.');
  }

  function aiSuccess() {
    if (consecutiveAIFailures >= aiFailureThreshold) {
      void alert('kick-ai-restored', 'Kick AI replies are working again.');
    }
    consecutiveAIFailures = 0;
  }

  return { connectionState, checkConnection, failure, aiFailure, aiSuccess };
}

module.exports = { createKickMessageDeduper, createKickHealthMonitor };
