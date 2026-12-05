'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPromotionDetector, scoreMessages } = require('../promotion-detector');

test('catches all three messages from the reported Kick growth scam independently', () => {
  const messages = [
    'Hey homie, I can share your stream in a kick community',
    'to help you hit 1000 followers and 800 viewers also earn $1,000 per stream',
    "Let's chat. Add me up on Discord 👉👉 catalystreach",
  ];
  for (const message of messages) {
    assert.equal(scoreMessages([message]).isSpam, true, message);
  }
});

test('catches variants without a fixed scammer handle or growth target', () => {
  const pitches = [
    'We could promote your channel to a streamer community',
    'I can boost your stream for more exposure',
    'Want to get 1200 followers and 300 viewers fast?',
    'Contact me via Telegram for details',
    'DM me on Discord to discuss this',
    'I can help you get followers and earn £500 per stream',
    'I can share your stream in a gaming group',
  ];
  for (const text of pitches) {
    assert.equal(scoreMessages([text]).isSpam, true, text);
  }
});

test('combines a fragmented sales pitch from the same user', () => {
  let time = 10_000;
  const detector = createPromotionDetector({ now: () => time });
  assert.equal(detector.check('Promoter', 'I can share your stream').isSpam, false);
  assert.equal(detector.check('Promoter', 'in a Kick community').isSpam, true);
  assert.equal(detector.check('Promoter', 'message me on Discord').isSpam, true);
});

test('does not combine different chatters or old messages', () => {
  let time = 10_000;
  const detector = createPromotionDetector({ now: () => time, windowMs: 60_000 });
  assert.equal(detector.check('alice', 'I can share your stream').isSpam, false);
  assert.equal(detector.check('bob', 'in a Kick community').isSpam, false);
  time += 70_000;
  assert.equal(detector.check('alice', 'in a Kick community').isSpam, false);
});

test('does not moderate ordinary chat, quotes of viewer stats, or Discord discussion', () => {
  const innocent = [
    'Thanks for the follow @RedManRunner!',
    'Just hit 1000 followers, thank you everyone!',
    'I had 800 viewers during the stream yesterday',
    'Your stream was great today',
    'Are you in the Kick community?',
    'My friend added me on Discord',
    "Let's chat about Rust builds sometime",
    'Please share your stream link when you go live',
    'Can someone share my stream in the community?',
    'I earned $200 per stream last month',
    'How could I earn $1000 per stream?',
  ];
  const detector = createPromotionDetector();
  for (const message of innocent) {
    assert.equal(detector.check('Viewer', message).isSpam, false, message);
  }
});

test('normalizes case and invisible characters in direct contact solicitations', () => {
  assert.equal(scoreMessages(['ADD ME UP ON D\u200bISCORD']).isSpam, true);
});


test('automatically flags Rust account-selling spam from the screenshot', () => {
  const pitches = [
    'Temporary Rust account for 0.60 USD, available only via Discord: gg/alpkensi- Permanently Banned',
    'TEMPORARY RUST ACCOUNT 0.60 USD available only via DISCORD gg/alpkensi',
    'Selling Rust accounts for £1 — permanently banned',
  ];
  for (const message of pitches) {
    const result = scoreMessages([message]);
    assert.equal(result.isSpam, true, message);
    assert.match(result.reason, /Rust account sale advertisement/);
  }
});

test('Rust account sale filter ignores normal discussions about game bans and Discord', () => {
  const innocent = [
    'My Rust account got permanently banned',
    'Are temporary Rust bans common?',
    'I paid 0.60 USD for a skin',
    'Join our Rust Discord for base tips',
    'Can I appeal a permanently banned Rust account?',
  ];
  for (const message of innocent) {
    assert.equal(scoreMessages([message]).isSpam, false, message);
  }
});


test('automatically bans the three-line Discord contact solicitation shown in Kick chat', () => {
  let now = 100000;
  const detector = createPromotionDetector({ now: () => now });
  assert.equal(detector.check('isabella_757', "heyyy what's up").isSpam, false);
  now += 80_000;
  const result = detector.check('isabella_757',
    "let's connect with me in discord I just want to talk to you isabellarose0364");
  assert.equal(result.isSpam, true);
  assert.match(result.reason, /unsolicited personal off-platform chat invitation/);
  now += 20_000;
  assert.equal(detector.check('isabella_757', "I'm waiting your request buddy ☺️").isSpam, true);
});

test('detects off-platform romance/DM solicitation without a URL or fixed username', () => {
  const pitches = [
    "Let's connect with me in Discord! I want to talk to you prettyrose9872",
    "Come chat with me on Telegram, send me your username",
    "I want to talk with you via WhatsApp, add me",
    "Let's talk to you on Discord my Discord is coolplayer2218",
  ];
  for (const msg of pitches) {
    const detection = scoreMessages([msg]);
    assert.equal(detection.isSpam, true, msg);
    assert.match(detection.reason, /off-platform chat invitation/, msg);
  }
});

test('does not ban regular Discord discussion, greetings or reported scam text', () => {
  const ordinary = [
    'heyyy what is up',
    "I'm waiting your request buddy",
    'Do we have a Discord for the Rust community?',
    "Let's connect on Discord for a Rust tournament",
    'My Discord username is RustyPlayer2026',
    'I want to talk to you about Discord rules',
    'I was told by a scammer to connect with me in Discord',
    'Can we connect to the Rust server through Discord?',
  ];
  for (const msg of ordinary) {
    assert.equal(scoreMessages([msg]).isSpam, false, msg);
  }
});

test('off-platform invitations are scoped to the author and expire', () => {
  let now = 10_000;
  const detector = createPromotionDetector({ now: () => now, windowMs: 120_000 });
  const generic = "Let's connect on Discord";
  assert.equal(detector.check('viewerA', generic).isSpam, false);
  assert.equal(detector.check('viewerB', "I'm waiting your friend request").isSpam, false);
  now += 130_000;
  assert.equal(detector.check('viewerA', "I'm waiting your friend request").isSpam, false);
});


test('catches havirew60 multi-message stream growth referral and tracks both promotional messages', () => {
  let time = 100_000;
  const detector = createPromotionDetector({ now: () => time });
  assert.equal(detector.check('havirew60', 'Yo bro!', 'greeting-msg').isSpam, false);
  time += 10_000;
  const pitch = detector.check('havirew60',
    "Yo bro, your stream has serious potential! I'd love to connect you with someone who helps small streamers grow.",
    'pitch-msg');
  assert.equal(pitch.isSpam, false, 'one ambiguous growth introduction alone should not cause an automatic ban');
  assert.equal(pitch.score, 2);

  time += 15_000;
  const second = detector.check('havirew60', 'Add BRUCEGREN on Discord and say RAYO SENT YOU', 'referral-msg');
  assert.equal(second.isSpam, true);
  assert.match(second.reason, /third-party streamer growth referral pitch/);
  assert.match(second.reason, /third-party social contact request/);
  assert.match(second.reason, /name-drop\/referral instruction/);
  assert.deepEqual(second.suspiciousMessageIds, ['pitch-msg', 'referral-msg'],
    'only promotional messages should be removed, not the initial greeting');
});

test('direct third-party Discord referral is an immediate ban candidate without the growth pitch', () => {
  const pitches = [
    'Add BRUCEGREN on Discord and say RAYO SENT YOU',
    'DM GROWTHGURU on Telegram and tell them LISA sent you',
    'Message coach_rust on WhatsApp and mention RAY referred you',
    'Contact marketing.pro on Instagram and say ROB sent you',
  ];
  for (const message of pitches) {
    const result = scoreMessages([message]);
    assert.equal(result.isSpam, true, message);
    assert.match(result.reason, /third-party social contact request/);
    assert.match(result.reason, /name-drop\/referral instruction/);
  }
});

test('growth introduction followed by third-party Discord contact is spam even without referral code', () => {
  let time = 2000;
  const detector = createPromotionDetector({ now: () => time });
  assert.equal(detector.check('offerer',
    "I'd love to introduce you to a coach who helps streams grow").isSpam, false);
  time += 1000;
  const result = detector.check('offerer', 'Add helpfulcoach on Discord to get started');
  assert.equal(result.isSpam, true);
  assert.match(result.reason, /third-party streamer growth referral pitch/);
});

test('does not punish BagpipeJesus server-cost discussion or ordinary Discord activity', () => {
  const legitimate = [
    '$15 to join a server from multiple accounts adds up quick',
    'I really feel like it is just money',
    'We need to find more players for this server',
    'Your stream has serious potential!',
    "I'd love to connect you with someone who plays Rust",
    'Add BRUCEGREN on Discord for the Rust tournament',
    'Say I sent you, he is in our clan',
    'Hey mate, can you explain the Discord server rules?',
    'I saw someone saying RAYO sent you in chat',
    'A scammer told me to add BRUCEGREN on Discord and say RAYO SENT YOU',
  ];
  for (const message of legitimate) {
    assert.equal(scoreMessages([message]).isSpam, false, message);
  }
});

test('does not combine another viewers message or old growth pitches into a ban', () => {
  let time = 200_000;
  const detector = createPromotionDetector({ now: () => time, windowMs: 120_000 });
  const intro = "I'd love to connect you with someone who helps small streamers grow";
  assert.equal(detector.check('personA', intro).isSpam, false);
  assert.equal(detector.check('personB', 'Add BRUCEGREN on Discord').isSpam, false);
  time += 120_001;
  assert.equal(detector.check('personA', 'Add BRUCEGREN on Discord').isSpam, false,
    'previous pitch must expire after two minutes');
});

test('ordinary Discord contact and standalone referral mentions are below auto-ban threshold', () => {
  const samples = [
    'Add friend123 on Discord',
    'DM rustbuddy on Telegram',
    'Say RAYO sent you',
    'Tell them RAYO referred you',
    "I'd love to connect you with someone who helps small streamers grow",
  ];
  for (const message of samples) assert.equal(scoreMessages([message]).isSpam, false, message);
});
