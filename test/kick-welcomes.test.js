'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFollowWelcomeManager, DEFAULT_WELCOMES } = require('../kick-welcomes');

test('Kick follow welcomes have a broad rotation without the repeated monitor joke', () => {
  assert.ok(DEFAULT_WELCOMES.length >= 12, 'provide enough variety for active follow periods');
  const messages = DEFAULT_WELCOMES.map(template => template('cyclingchris648'));
  assert.equal(new Set(messages).size, messages.length, 'all welcome templates must be distinct');
  for (const message of messages) {
    assert.match(message, /@cyclingchris648/i);
    assert.ok(message.length <= 220, 'avoid long spammy chat responses');
    assert.doesNotMatch(message, /monitor refresh rate|https?:\/\//i);
  }
});

test('Pusher and webhook events both use the same once-per-follower guard', () => {
  let now = 1000;
  const manager = createFollowWelcomeManager({ now: () => now, random: () => 0 });
  assert.match(manager.next('cyclingchris648'), /@cyclingchris648/);
  assert.equal(manager.next('CyclingChris648'), null, 'webhook should not repeat a Pusher welcome');
  assert.equal(manager.next('cyclingchris648'), null, 'retries should not repeat a welcome');
  assert.ok(manager.next('AnotherViewer'));
  assert.equal(manager.next('anotherviewer'), null);
});

test('every follower gets a different welcome until the rotation is exhausted', () => {
  const manager = createFollowWelcomeManager({ random: () => 0 });
  const welcomed = Array.from({ length: DEFAULT_WELCOMES.length }, (_, index) =>
    manager.next('member_' + index));
  assert.equal(new Set(welcomed.map(msg => msg.replace(/member_\d+/g, 'USER'))).size,
    DEFAULT_WELCOMES.length, 'no template should be reused before the cycle ends');
});

test('welcome line is not immediately repeated when the rotation refills', () => {
  const manager = createFollowWelcomeManager({
    templates: ['hello {name}', 'hey {name}', 'welcome {name}'],
    random: () => 0,
  });
  const greetings = Array.from({ length: 10 }, (_, i) => manager.next('viewer_' + i));
  const normalized = greetings.map(x => x.replace(/viewer_\d+/g, 'NAME'));
  for (let i = 1; i < normalized.length; i++) {
    assert.notEqual(normalized[i], normalized[i - 1], 'no adjacent repeat across refill');
  }
});

test('the same follower can be welcomed after the deduplication period', () => {
  let now = 50;
  const manager = createFollowWelcomeManager({ now: () => now, dedupeMs: 60_000 });
  assert.ok(manager.next('rustplayer'));
  now += 59_999;
  assert.equal(manager.next('rustplayer'), null);
  now++;
  assert.ok(manager.next('rustplayer'));
});

test('invalid or placeholder usernames do not cause public mentions', () => {
  const manager = createFollowWelcomeManager();
  for (const name of ['Someone', 'anonymous', 'unknown', '', '@everyone', 'viewer name',
    'http://example.com', '<@123456789>', 'a', 'veryveryveryveryveryverylongname']) {
    assert.equal(manager.next(name), null, name);
  }
  assert.ok(manager.next('valid_name'));
});

test('follower deduplication map has a bounded size', () => {
  const manager = createFollowWelcomeManager({ maxFollowers: 2 });
  assert.ok(manager.next('memberA'));
  assert.ok(manager.next('memberB'));
  assert.ok(manager.next('memberC'));
  assert.ok(manager.next('memberA'), 'the oldest record can be evicted when at capacity');
  assert.equal(manager.next('memberC'), null, 'recent follower stays protected');
});

test('empty rotation configuration is rejected', () => {
  assert.throws(() => createFollowWelcomeManager({ templates: [] }), /template/i);
});
