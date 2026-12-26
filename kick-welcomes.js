'use strict';

// Shared by Kick's Pusher and signed webhook follow events. No AI cost.
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FOLLOWERS = 3000;

const DEFAULT_WELCOMES = [
  name => 'oi oi @' + name + ', welcome to the EvilSheep gang! 🐑 grab a seat, mate',
  name => '@' + name + ' joined the flock — cheers for the follow, legend',
  name => 'welcome in @' + name + '! enjoy the Rust chaos and a bit of Welsh banter',
  name => '@' + name + ' just followed — another brave soul entering the Rust madness',
  name => 'nice one @' + name + ', welcome aboard! do not mind the occasional skill issue',
  name => 'oi @' + name + ', good to have you here. pull up a chair',
  name => '@' + name + ' is in the gang now — the stand-spraying lessons are complimentary',
  name => 'welcome @' + name + '! the AKs are loud and the banter is louder',
  name => '@' + name + ' has joined us — cheers for backing 5HeadNN 🐑',
  name => 'big welcome to @' + name + '! here is to good fights and questionable decisions',
  name => '@' + name + ', welcome to the stream! chat is better with another mate',
  name => 'oi oi @' + name + ', another legend in the EvilSheep crew',
  name => '@' + name + ' welcome in! 5Head will demonstrate the standing spray shortly',
  name => 'cheers for the follow @' + name + ' — enjoy the game and the chaos',
  name => '@' + name + ' welcome! no refunds on the Rust banter, I am afraid',
  name => 'welcome to the flock @' + name + ' 🐑 hope you enjoy the stream',
];

function createFollowWelcomeManager({
  templates = DEFAULT_WELCOMES,
  now = Date.now,
  random = Math.random,
  dedupeMs = DAY_MS,
  maxFollowers = MAX_FOLLOWERS,
} = {}) {
  if (!Array.isArray(templates) || templates.length === 0) {
    throw new Error('At least one welcome template is required');
  }
  const welcomed = new Map();
  let queue = [];
  let previousIndex = -1;

  function freshQueue() {
    const order = Array.from({ length: templates.length }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
      [order[i], order[j]] = [order[j], order[i]];
    }
    // Avoid repeating the last phrase of the previous rotation on refill.
    if (order.length > 1 && order[0] === previousIndex) {
      const swapIndex = order.findIndex(index => index !== previousIndex);
      [order[0], order[swapIndex]] = [order[swapIndex], order[0]];
    }
    return order;
  }

  function next(username) {
    const name = String(username || '').trim();
    // Kick usernames are alphanumeric/underscore. Do not echo unsafe metadata.
    if (!/^[a-z0-9_]{2,25}$/i.test(name) || /^(?:someone|unknown|anonymous)$/i.test(name)) {
      return null;
    }

    const key = name.toLowerCase();
    const time = now();
    const lastTime = welcomed.get(key);
    if (lastTime !== undefined && time - lastTime < dedupeMs) return null;

    // Reserve synchronously so simultaneous Pusher and webhook events cannot
    // greet the same follower twice.
    welcomed.delete(key);
    welcomed.set(key, time);
    if (welcomed.size > maxFollowers) {
      for (const [id, timestamp] of welcomed) {
        if (time - timestamp >= dedupeMs || welcomed.size > maxFollowers) welcomed.delete(id);
        if (welcomed.size <= maxFollowers) break;
      }
    }

    if (!queue.length) queue = freshQueue();
    const index = queue.shift();
    previousIndex = index;
    const template = templates[index];
    return typeof template === 'function' ? template(name) : String(template).replace(/\{name\}/g, name);
  }

  return { next };
}

module.exports = { createFollowWelcomeManager, DEFAULT_WELCOMES };
