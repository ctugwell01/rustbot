'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createKickMessageDeduper, createKickHealthMonitor } = require('../kick-reliability');

function makeMonitor(options = {}) {
  let now = 1000;
  const alerts = [];
  const monitor = createKickHealthMonitor({
    now: () => now,
    notify: async info => { alerts.push(info); return true; },
    ...options,
  });
  return { monitor, alerts, advance: millis => { now += millis; } };
}

test('Pusher and webhook copies of the same Kick chat ID are handled exactly once', () => {
  const deduper = createKickMessageDeduper();
  assert.equal(deduper.shouldProcess('same-kick-message-id'), true);
  assert.equal(deduper.shouldProcess('same-kick-message-id'), false);
  assert.equal(deduper.shouldProcess('other-message-id'), true);
});

test('dedupe reserves IDs synchronously before async moderation can begin', async () => {
  const deduper = createKickMessageDeduper();
  const outputs = await Promise.all(Array.from({ length: 20 }, async () =>
    deduper.shouldProcess('same-id')));
  assert.equal(outputs.filter(Boolean).length, 1);
});

test('identical text and different Kick IDs never suppress legitimate chat', () => {
  const deduper = createKickMessageDeduper();
  for (const id of ['first', 'second', 'third']) assert.equal(deduper.shouldProcess(id), true);
});

test('unknown or malformed message IDs do not drop messages', () => {
  const deduper = createKickMessageDeduper();
  assert.equal(deduper.shouldProcess(null), true);
  assert.equal(deduper.shouldProcess(undefined), true);
  assert.equal(deduper.shouldProcess(''), true);
  assert.equal(deduper.shouldProcess('a'.repeat(200)), true);
});

test('message IDs are reusable after deduplication window', () => {
  let now = 100;
  const d = createKickMessageDeduper({ now: () => now, windowMs: 10000 });
  assert.equal(d.shouldProcess('reusable'), true);
  now += 9999;
  assert.equal(d.shouldProcess('reusable'), false);
  now++;
  assert.equal(d.shouldProcess('reusable'), true);
});

test('deduplication memory is bounded for a busy stream', () => {
  const d = createKickMessageDeduper({ maxEntries: 2 });
  assert.equal(d.shouldProcess('old'), true);
  assert.equal(d.shouldProcess('newer'), true);
  assert.equal(d.shouldProcess('newest'), true);
  assert.equal(d.shouldProcess('old'), true, 'evicted ID is allowed again');
  assert.equal(d.shouldProcess('newest'), false, 'recent entry is still protected');
});

test('a quiet stream does not trigger a false disconnect alert', async () => {
  const { monitor, alerts, advance } = makeMonitor();
  monitor.connectionState('connected');
  advance(90 * 60 * 1000);
  await monitor.checkConnection();
  assert.equal(alerts.length, 0);
});

test('temporary disconnect never alerts, a sustained outage does', async () => {
  const { monitor, alerts, advance } = makeMonitor();
  monitor.connectionState('connecting');
  advance(5 * 60 * 1000);
  await monitor.checkConnection();
  assert.equal(alerts.length, 0, 'initial connection warm-up is not a confirmed outage');
  monitor.connectionState('connected');
  monitor.connectionState('disconnected');
  advance(119000);
  await monitor.checkConnection();
  assert.equal(alerts.length, 0);
  advance(1000);
  assert.equal(await monitor.checkConnection(), true);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'kick-connection-down');
});

test('sustained disconnect alerts are rate-limited and recovery is announced', async () => {
  const { monitor, alerts, advance } = makeMonitor();
  monitor.connectionState('connected');
  monitor.connectionState('disconnected');
  advance(2 * 60 * 1000);
  await monitor.checkConnection();
  await monitor.checkConnection();
  assert.equal(alerts.length, 1);
  monitor.connectionState('connected');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].kind, 'kick-connection-restored');
});

test('AI provider outages only alert after three consecutive failed replies', async () => {
  const { monitor, alerts } = makeMonitor();
  await monitor.aiFailure();
  await monitor.aiFailure();
  assert.equal(alerts.length, 0);
  await monitor.aiFailure();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'kick-ai-failing');
  await monitor.aiFailure();
  assert.equal(alerts.length, 1);
  monitor.aiSuccess();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(alerts[1].kind, 'kick-ai-restored');
});

test('an AI success before the threshold resets failure streak', async () => {
  const { monitor, alerts } = makeMonitor();
  await monitor.aiFailure();
  await monitor.aiFailure();
  monitor.aiSuccess();
  await monitor.aiFailure();
  assert.equal(alerts.length, 0);
});

test('ban and auth failures get private-alert requests with cooldown', async () => {
  const { monitor, alerts, advance } = makeMonitor();
  await monitor.failure('kick-ban-failed', 'Kick moderation request failed');
  await monitor.failure('kick-ban-failed', 'Another failure');
  await monitor.failure('kick-chat-auth', 'Main OAuth expired');
  assert.deepEqual(alerts.map(a => a.kind), ['kick-ban-failed', 'kick-chat-auth']);
  advance(30 * 60 * 1000);
  await monitor.failure('kick-ban-failed', 'Still failing');
  assert.equal(alerts.length, 3);
});

test('failed private delivery is retried on next signal and health messages are bounded', async () => {
  let deliveries = 0;
  let seen = null;
  const monitor = createKickHealthMonitor({ now: () => 300,
    notify: async payload => { seen = payload; return ++deliveries > 1; },
  });
  assert.equal(await monitor.failure('kick-ban-failed', 'first'), false);
  assert.equal(await monitor.failure('kick-ban-failed', 'second'), true);
  assert.equal(deliveries, 2);
  assert.equal(await monitor.failure('bad kind @everyone', 'oops'), false);
  assert.equal(seen.message, 'second');
});

test('source code routes both Kick event sources through message-ID guard', () => {
  const bot = fs.readFileSync(path.join(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(bot, /chatRoom\.bind\('App\\\\Events\\\\ChatMessageEvent', d => processMessage\(d\)/);
  assert.match(bot, /eventType === 'chat\.message\.sent'/);
  assert.match(bot, /kickMessageDeduper\.shouldProcess\(data\.id \|\| data\.message_id\)/);
});

test('health notifications never fall back to public channels', () => {
  const discord = fs.readFileSync(path.join(__dirname, '..', 'discord.js'), 'utf8');
  assert.match(discord, /!publicPermissions\.has\(PermissionFlagsBits\.ViewChannel\)/);
  assert.match(discord, /client\.users\.fetch\(guild\.ownerId\)/);
  assert.match(discord, /module\.exports = \{[^}]*notifyHealthAlert/);
  assert.doesNotMatch(discord.slice(discord.indexOf('async function sendPrivateHealthAlert'),
    discord.indexOf('async function notifyHealthAlert')), /generalChannel\.send/);
});
