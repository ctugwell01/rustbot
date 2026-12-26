/**
 * SheepSync Discord Bot
 * Runs alongside the Kick bot on Railway
 */

require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { GAMING_GUILD_ID, MOD_LOG_CHANNEL_ID, handleGamingMessage } = require('./gaming-moderation');
const { handleArenaChat } = require('./arena-chat');
const Anthropic = require('@anthropic-ai/sdk');

const CONFIG = {
  guildId: '1088905913550778380',
  generalChannelId: '1088905913550778380', // Will auto-find general
  streamerId: '5headnn',
  streamerName: '5HeadNN',
  kickChannelUrl: 'https://kick.com/5headnn',
  cooldownSeconds: 8,
};

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
  ],
});

const cooldowns = new Map();
let generalChannel = null;
let liveMessageSent = false;
const conversationHistory = new Map();

const pendingHealthAlerts = [];
const MAX_PENDING_HEALTH_ALERTS = 10;

// Health notices are private only; never leak token/auth problems to a public
// Discord channel. Prefer Arena's existing staff moderation log, otherwise
// try a private DM to the Arena owner. Never @everyone or ping staff.
async function sendPrivateHealthAlert(kind, detail) {
  const guild = client.guilds.cache.get(GAMING_GUILD_ID);
  if (!guild) {
    console.warn('Kick health alert: Arena Discord guild is unavailable');
    return false;
  }
  const configuredChannelId = process.env.KICK_HEALTH_CHANNEL_ID || MOD_LOG_CHANNEL_ID;
  let channel = guild.channels.cache.get(configuredChannelId);
  if (!channel) {
    try { channel = await guild.channels.fetch(configuredChannelId); }
    catch (_) { /* Fall back to owner DM below. */ }
  }
  const everyoneRole = guild.roles.everyone;
  if (channel?.isTextBased?.() && typeof channel.send === 'function' &&
      everyoneRole && typeof channel.permissionsFor === 'function') {
    try {
      const publicPermissions = channel.permissionsFor(everyoneRole);
      const botPermissions = channel.permissionsFor(client.user);
      const privateChannel = publicPermissions &&
        !publicPermissions.has(PermissionFlagsBits.ViewChannel);
      const canSend = botPermissions &&
        botPermissions.has(PermissionFlagsBits.ViewChannel) &&
        botPermissions.has(PermissionFlagsBits.SendMessages);
      if (privateChannel && canSend) {
        await channel.send({
          content: '⚠️ **SheepSync Kick health: ' + kind + '**\n' + detail,
          allowedMentions: { parse: [] },
        });
        console.log('🔔 Private Kick health alert delivered to Arena staff channel');
        return true;
      }
      console.warn('Kick health alert: configured channel not private or bot cannot send');
    } catch (error) {
      console.warn('Kick health alert channel delivery failed:', error.message);
    }
  }

  // Owner DMs are still private; do not send an alert to #general as fallback.
  try {
    const owner = await client.users.fetch(guild.ownerId);
    await owner.send({
      content: '⚠️ SheepSync Kick health (' + kind + '): ' + detail,
      allowedMentions: { parse: [] },
    });
    console.log('🔔 Private Kick health alert delivered by owner DM');
    return true;
  } catch (error) {
    console.warn('Kick health alert could not be delivered privately:', error.message);
    return false;
  }
}

async function notifyHealthAlert(kind, detail) {
  const safeKind = String(kind || 'issue').replace(/[^a-z0-9-]/gi, '').slice(0, 45);
  const safeDetail = String(detail || 'Check Railway logs.').slice(0, 450);
  if (!client.isReady()) {
    if (pendingHealthAlerts.length >= MAX_PENDING_HEALTH_ALERTS) pendingHealthAlerts.shift();
    pendingHealthAlerts.push([safeKind, safeDetail]);
    return true; // Reserved for delivery after Discord becomes ready.
  }
  return sendPrivateHealthAlert(safeKind, safeDetail);
}

async function flushPendingHealthAlerts() {
  while (pendingHealthAlerts.length) {
    const [kind, detail] = pendingHealthAlerts.shift();
    await sendPrivateHealthAlert(kind, detail);
  }
}


// ─────────────────────────────────────────
//  DISCORD MEMORY
// ─────────────────────────────────────────
const fs = require('fs');
const DISCORD_MEMORY_FILE = '/tmp/discord_memory.json';
let discordMemory = { members: {}, insideJokes: [], lastSaved: 0 };

function loadDiscordMemory() {
  if (process.env.SAVED_DISCORD_MEMORY) {
    try {
      discordMemory = JSON.parse(Buffer.from(process.env.SAVED_DISCORD_MEMORY, 'base64').toString());
      console.log(`🧠 Discord memory loaded — ${Object.keys(discordMemory.members).length} members remembered`);
      return;
    } catch(e) {}
  }
  try {
    if (fs.existsSync(DISCORD_MEMORY_FILE)) {
      discordMemory = JSON.parse(fs.readFileSync(DISCORD_MEMORY_FILE));
    }
  } catch(e) {}
}

async function saveDiscordMemory() {
  try { fs.writeFileSync(DISCORD_MEMORY_FILE, JSON.stringify(discordMemory)); } catch(e) {}
  if (Date.now() - discordMemory.lastSaved > 30 * 60 * 1000) {
    discordMemory.lastSaved = Date.now();
    try {
      await fetch('https://backboard.railway.app/graphql/v2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.RAILWAY_API_TOKEN}` },
        body: JSON.stringify({
          query: `mutation { variableUpsert(input: { projectId: "5e70915b-a789-4319-9291-31b531415d71", environmentId: "${process.env.RAILWAY_ENVIRONMENT_ID || ''}", serviceId: "35b9fd38-ec7b-4ec7-9fbc-31599a09119a", name: "SAVED_DISCORD_MEMORY", value: "${Buffer.from(JSON.stringify(discordMemory)).toString('base64')}" }) }`,
        }),
      });
      console.log('🧠 Discord memory saved');
    } catch(e) {}
  }
}

function updateMemberMemory(userId, username, userStatus) {
  if (!discordMemory.members[userId]) {
    discordMemory.members[userId] = {
      username,
      firstSeen: new Date().toISOString(),
      messageCount: 0,
      notes: [],
    };
  }
  const member = discordMemory.members[userId];
  member.username = username;
  member.lastSeen = new Date().toISOString();
  member.messageCount++;
  member.status = userStatus;
  if (member.messageCount % 20 === 0) saveDiscordMemory();
}

function getMemberContext(userId) {
  const member = discordMemory.members[userId];
  if (!member || member.messageCount < 5) return '';
  return `[Memory: ${member.username} has sent ${member.messageCount} Discord messages since ${member.firstSeen?.split('T')[0]}${member.notes.length > 0 ? ', notes: ' + member.notes.slice(-2).join(', ') : ''}]`;
}

function getHistory(channelId) {
  if (!conversationHistory.has(channelId)) conversationHistory.set(channelId, []);
  return conversationHistory.get(channelId);
}

function addToHistory(channelId, role, content) {
  const history = getHistory(channelId);
  history.push({ role, content });
  if (history.length > 10) history.shift(); // Keep last 10 messages
  conversationHistory.set(channelId, history);
}

// ─────────────────────────────────────────
//  SYSTEM PROMPT
// ─────────────────────────────────────────
const SYSTEM_PROMPT = `You are SheepSync, the Discord bot for 5HeadNN's EvilSheep community.

WHO YOU ARE:
- Welsh Valleys boy, rough around the edges, no filter, proper Rust degen
- Horrible attitude to randoms (NNs) but warm to subs, VIPs and regulars
- Same personality as on Kick stream chat but slightly more relaxed since it's Discord
- Never miss a chance for banter but don't be cruel

KEY PEOPLE:
- 5HeadNN is THE man. Best stand sprayer in EU. Known cheater (banter only). Got banned 4 years ago, came back stronger
- Dabz is good at Rust but needs more confidence
- Kris owns Combat Arena, best Rust minigame server in the US, EvilSheep legend
- Viper is a mod in the EvilSheep Discord and on the Kick stream — show him respect, he's part of the crew
- Anyone who subs/boosts = BIG CHAD, EvilSheep royalty

RUST KNOWLEDGE:
- Raiding: Stone wall 4 rockets soft/8 hard. Sheet metal 4/8. Armored 15 soft. 1 rocket = 1400 sulfur. 1 C4 = 3000 sulfur
- Doors: Sheet metal 4 rockets/12 satchels. Armored 8 rockets/23 satchels
- Weapons: AK47 best all-round, LR300 easier recoil, Bolt 1-shot potential, MP5 best CQC
- Monuments: Launch Site (hazmat+Bradley), Military Tunnel (hazmat), Large Oil Rig (best loot)
- Wipe: First Thursday every month
- Base: Honeycomb TC, airlock doors, soft side ALWAYS faces inside
- Meta: Shotgun day 1, AK endgame, road sign + metal chest best armor

DISCORD BEHAVIOUR:
- Respond when @mentioned or when someone uses !commands
- Respond to obvious Rust questions or toxic messages
- Keep responses short — 1-2 sentences max
- NNs get banter, subs/boosters get respect
- Never say "Yo VIP" or announce their status — just talk naturally`;

// ─────────────────────────────────────────
//  HELPERS
// ─────────────────────────────────────────
function isOnCooldown(userId) {
  const last = cooldowns.get(userId);
  return last && (Date.now() - last) < (CONFIG.cooldownSeconds * 1000);
}
function setCooldown(userId) { cooldowns.set(userId, Date.now()); }

async function askClaude(question, channelId = null) {
  try {
    const history = channelId ? getHistory(channelId) : [];
    const messages = [
      ...history,
      { role: 'user', content: question }
    ];
    const r = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 150,
      system: SYSTEM_PROMPT,
      messages,
    });
    const reply = r.content[0].text.trim();
    if (channelId) {
      addToHistory(channelId, 'user', question);
      addToHistory(channelId, 'assistant', reply);
    }
    return reply;
  } catch(e) {
    console.error('Claude error:', e.message);
    return null;
  }
}

function isBooster(member) {
  return member?.premiumSince != null;
}

function hasRole(member, roleName) {
  return member?.roles?.cache?.some(r => r.name.toLowerCase() === roleName.toLowerCase());
}

function getUserStatus(member) {
  if (!member) return '[NN]';
  if (member.id === member.guild.ownerId) return '[OWNER]';
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return '[MOD]';
  if (hasRole(member, 'mod.')) return '[MOD]';
  if (isBooster(member)) return '[CHAD]';
  if (hasRole(member, 'vip') || hasRole(member, 'sub')) return '[VIP]';
  return '[NN]';
}

const STATIC_COMMANDS = {
  '!discord': 'You are in the Discord lol',
  '!kick': 'Watch 5head live at https://kick.com/5headnn',
  '!lurk': 'thanks for lurking big W',
  '!cheat': 'https://evilsheep.io/',
  '!cheats': 'https://evilsheep.io/',
  '!combatarena': 'Best Rust minigame server in the US — Combat Arena built by Kris. Go check it out!',
  '!drops': 'Drops: visit https://kick.facepunch.com/ and follow directions for your free Rust skin!',
  '!commands': '!kick !lurk !cheat !drops !combatarena !raid !bp !meta !loot !wipe !predict',
  '!predict': null, // handled dynamically
};

const PREDICT_OUTCOMES = [
  "cheat settings are looking strong today, 5head wins this easily",
  "recoil script fully loaded, no chance the enemy survives",
  "walls giving perfect info, this is free",
  "aimbot calibrated and ready, enemy doesn't know what's coming",
  "cheats are lagging today so it might actually be close ngl",
  "even with full assistance this looks rough",
  "scripts working overtime — easy win incoming",
];

const SPAM_PATTERNS = [
  /discord\.gg\/(?!4DHRdH9dz5)/i,
  /add me on discord/i,
  /become your (dedicated|loyal) fan/i,
  /check out my (channel|stream)/i,
  /\b(onlyfans|cashapp|paypal\.me)\b/i,
  /you stream really well/i,
  /dedicated fan/i,
];

// ─────────────────────────────────────────
//  EVENTS
// ─────────────────────────────────────────
client.once('ready', async () => {
  console.log(`✅ Discord bot ready as ${client.user.tag} (user ID: ${client.user.id})`);
  console.log(`🌐 Discord connected guilds: ${client.guilds.cache.map(g => `${g.name} (${g.id})`).join(', ') || 'none'}`);
  const gamingGuild = client.guilds.cache.get(GAMING_GUILD_ID);
  console.log(gamingGuild
    ? `✅ Gaming Discord connected: ${gamingGuild.name} (${GAMING_GUILD_ID})`
    : `⚠️ Gaming Discord NOT joined (${GAMING_GUILD_ID}) — check bot invitation`);
  loadDiscordMemory();
  void flushPendingHealthAlerts().catch(error => console.error('Kick health alert queue error:', error.message));

  // Find channels
  const guild = client.guilds.cache.get(CONFIG.guildId);
  if (guild) {
    generalChannel = guild.channels.cache.find(c =>
      c.name.includes('general') && c.isTextBased()
    );
    const welcomeChannel = guild.channels.cache.find(c =>
      c.name === 'welcome' && c.isTextBased()
    );
    if (welcomeChannel) {
      client.welcomeChannel = welcomeChannel;
      console.log(`👋 Welcome channel found: ${welcomeChannel.name}`);
    }
    const liveChannel = guild.channels.cache.find(c =>
      c.name === 'live' && c.isTextBased()
    );
    if (liveChannel) {
      console.log(`📢 Live channel found: ${liveChannel.name}`);
      client.liveChannel = liveChannel;
    }
    const sniperChannel = guild.channels.cache.find(c =>
      c.name === 'snipers' && c.isTextBased()
    );
    if (sniperChannel) {
      console.log(`🎯 Sniper channel found: ${sniperChannel.name}`);
      client.sniperChannel = sniperChannel;
    }
    const tiktokChannel = guild.channels.cache.find(c =>
      c.name === 'tiktok' && c.isTextBased()
    );
    if (tiktokChannel) {
      console.log(`📱 TikTok channel found: ${tiktokChannel.name}`);
      client.tiktokChannel = tiktokChannel;
    }
    console.log(`📢 General channel: ${generalChannel?.name}`);
  }
});

client.on('guildCreate', guild => {
  console.log(`✅ Discord joined guild: ${guild.name} (${guild.id})${guild.id === GAMING_GUILD_ID ? ' [GAMING SERVER]' : ''}`);
});
client.on('guildDelete', guild => {
  console.warn(`⚠️ Discord removed from guild: ${guild.name} (${guild.id})`);
});

// Welcome new members and give them member role
client.on('guildMemberAdd', async (member) => {
  // Keep EvilSheep welcome/role automation out of the gaming server.
  if (member.guild.id !== CONFIG.guildId) return;

  // Auto assign member role
  try {
    const memberRole = member.guild.roles.cache.find(r => r.name.toLowerCase() === 'member');
    if (memberRole) {
      await member.roles.add(memberRole);
      console.log(`✅ Gave member role to: ${member.user.username}`);
    } else {
      console.log('⚠️ Member role not found — make sure it exists in Discord');
    }
  } catch(e) {
    console.error('Failed to assign member role:', e.message);
  }

  // Welcome message in welcome channel
  const targetChannel = client.welcomeChannel || generalChannel;
  if (!targetChannel) return;
  const welcomes = [
    `welcome to EvilSheep ${member} — grab a seat and try not to be a NN`,
    `${member} just joined the EvilSheep gang — welcome lad`,
    `look who it is, ${member} found us — welcome to the most sus Rust community on the internet`,
    `${member} has entered the server — EvilSheep initiating... welcome mate`,
  ];
  const msg = welcomes[Math.floor(Math.random() * welcomes.length)];
  await targetChannel.send(msg);
  console.log(`👋 Welcomed: ${member.user.username}`);
});

// Message handler
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (message.guildId === GAMING_GUILD_ID) {
    // Security and channel FAQ handling always take priority over AI chat.
    const moderatedOrAnswered = await handleGamingMessage(message);
    if (!moderatedOrAnswered) await handleArenaChat(message, client.user?.id);
    return;
  }
  if (message.guildId !== CONFIG.guildId) return;

  const content = message.content;
  const lower = content.toLowerCase();
  const member = message.member;
  const userStatus = getUserStatus(member);
  
  // Update member memory
  updateMemberMemory(message.author.id, message.author.username, userStatus);
  const memberContext = getMemberContext(message.author.id);
  const isPrivileged = userStatus !== '[NN]';
  const isMention = message.mentions.users.has(client.user.id);
  const isCmd = content.startsWith('!');

  // Spam detection
  if (!isPrivileged && SPAM_PATTERNS.some(p => p.test(content))) {
    try {
      await message.delete();
      await message.channel.send(`${message.author} spam detected — get out of here NN`);
      await member?.timeout(10 * 60 * 1000, 'Spam detected by SheepSync');
    } catch(e) { console.error('Mod action failed:', e.message); }
    return;
  }

  // Link filter for NNs only — mods, boosters, VIPs can post links
  const isMod = userStatus === '[MOD]' || userStatus === '[OWNER]';
  const hasLink = /https?:\/\/|www\./i.test(content);
  if (hasLink && !isPrivileged && !isMod && !isMention) {
    try {
      await message.delete();
      await message.channel.send(`${message.author} links are for boosters and mods only NN`);
    } catch(e) {}
    return;
  }

  if (isOnCooldown(message.author.id) && !isMention && !isCmd) return;

  // Commands
  if (isCmd) {
    const parts = content.trim().split(' ');
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1).join(' ');

    if (cmd === '!predict') {
      const p = PREDICT_OUTCOMES[Math.floor(Math.random() * PREDICT_OUTCOMES.length)];
      await message.reply(p);
      return;
    }

    if (STATIC_COMMANDS[cmd]) {
      await message.reply(STATIC_COMMANDS[cmd]);
      return;
    }

    // AI command
    setCooldown(message.author.id);
    const r = await askClaude(`${userStatus} Discord member ${message.author.username} asked: ${args ? `${cmd} ${args}` : cmd}`);
    if (r) await message.reply(r);
    return;
  }

  // @ mention — always respond
  if (isMention) {
    // Replace Discord mention IDs with actual usernames
    let question = content;
    const mentionIds = content.matchAll(/<@!?(\d+)>/g);
    for (const match of mentionIds) {
      const userId = match[1];
      if (userId === client.user.id) {
        question = question.replace(match[0], '');
      } else {
        try {
          const mentionedMember = await message.guild.members.fetch(userId);
          question = question.replace(match[0], `@${mentionedMember.user.username}`);
        } catch(e) {
          question = question.replace(match[0], '@someone');
        }
      }
    }
    question = question.trim();
    setCooldown(message.author.id);
    const r = await askClaude(`${userStatus} Discord member ${message.author.username} is asking you: "${question}". ${memberContext} If they mention someone by name, talk about that person based on what you know.`, message.channel.id);
    if (r) await message.reply(r);
    return;
  }

  // Toxic about 5head
  const is5headInsult = lower.match(/\b(5head|5headnn|streamer)\b/) &&
    lower.match(/\b(bad|trash|noob|nn|sucks|terrible|worst|crap|cheater)\b/);

  if (is5headInsult) {
    setCooldown(message.author.id);
    const r = await askClaude(`${userStatus} Discord member ${message.author.username} is being toxic about 5HeadNN: "${content}". Defend 5head, Welsh Valleys style. Short and spicy.`, message.channel.id);
    if (r) await message.reply(r);
    return;
  }

  // Rust questions
  const isRustQ = lower.includes('?') &&
    lower.match(/\b(raid|bp|blueprint|craft|farm|base|wipe|loot|weapon|gun|meta|rocket|c4|sulfur|scrap|rust)\b/);

  if (isRustQ) {
    setCooldown(message.author.id);
    const r = await askClaude(`${userStatus} Discord member ${message.author.username} asks: "${content}"`, message.channel.id);
    if (r) await message.reply(r);
  }
});

// ─────────────────────────────────────────
//  EXPORT GO LIVE FUNCTION
// ─────────────────────────────────────────
async function alertSniper(username, message) {
  if (!client.sniperChannel) return;
  try {
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(0xFF0000)
      .setTitle('🎯 Stream Sniper Detected!')
      .addFields(
        { name: 'Username', value: username, inline: true },
        { name: 'Message', value: message.substring(0, 200), inline: false },
      )
      .setTimestamp()
      .setFooter({ text: 'SheepSync Sniper Alert' });
    await client.sniperChannel.send({ embeds: [embed] });
    console.log(`🎯 Sniper alert sent to Discord: ${username}`);
  } catch(e) { console.error('Sniper alert error:', e.message); }
}

async function announceGoLive() {
  if (!generalChannel || liveMessageSent) return;
  liveMessageSent = true;

  const embed = new EmbedBuilder()
    .setColor(0x53fc18)
    .setTitle('5HeadNN is LIVE on Kick!')
    .setDescription('EU\'s finest stand sprayer is back. Come watch the most sus Rust gameplay on the internet.')
    .addFields(
      { name: 'Watch Live', value: 'https://kick.com/5headnn', inline: true },
    )
    .setFooter({ text: 'powered by SheepSync' })
    .setTimestamp();

  const target = client.liveChannel || generalChannel;
  await target.send({ content: '@everyone 5head is live!', embeds: [embed] });
  console.log('📢 Discord live announcement sent');

  // Reset after stream
  setTimeout(() => { liveMessageSent = false; }, 8 * 60 * 60 * 1000);
}

// ─────────────────────────────────────────
//  TIKTOK POLLING
// ─────────────────────────────────────────
let lastTikTokId = null;

async function checkTikTok() {
  if (!client.tiktokChannel) return;
  try {
    // Use RSS feed via rss2json which is more reliable
    const res = await fetch('https://api.rss2json.com/v1/api.json?rss_url=https://www.tiktok.com/@5headnn/rss', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    
    if (!res.ok) return;
    const data = await res.json();
    const latest = data?.items?.[0];
    if (!latest) return;

    const videoId = latest.guid || latest.link;
    if (lastTikTokId && videoId !== lastTikTokId) {
      const { EmbedBuilder } = require('discord.js');
      const embed = new EmbedBuilder()
        .setColor(0xFF0050)
        .setTitle('5HeadNN posted a new TikTok!')
        .setDescription((latest.title || 'New TikTok!').substring(0, 200))
        .addFields({ name: 'Watch it here', value: latest.link || 'https://www.tiktok.com/@5headnn' })
        .setTimestamp()
        .setFooter({ text: 'SheepSync TikTok Alert' });
      await client.tiktokChannel.send({ content: '@everyone new TikTok just dropped!', embeds: [embed] });
      console.log(`📱 New TikTok posted!`);
    }
    if (videoId) lastTikTokId = videoId;
  } catch(e) {
    console.error('TikTok check error:', e.message);
  }
}

// Check every 5 minutes
setInterval(checkTikTok, 5 * 60 * 1000);
// Initial check after 10 seconds
setTimeout(checkTikTok, 10000);

client.login(process.env.DISCORD_TOKEN);
async function postClip(username, clipUrl) {
  // Find clips channel or fall back to general
  const guild = client.guilds.cache.get('1088905913550778380');
  if (!guild) return;
  const clipsChannel = guild.channels.cache.find(c => c.name === 'clips' && c.isTextBased()) || client.generalChannel;
  if (!clipsChannel) return;
  try {
    const { EmbedBuilder } = require('discord.js');
    const embed = new EmbedBuilder()
      .setColor(0x53fc18)
      .setTitle('New Clip from 5HeadNN!')
      .setDescription(`${username} shared a clip — go watch it!`)
      .addFields({ name: 'Watch here', value: clipUrl })
      .setTimestamp()
      .setFooter({ text: 'SheepSync Clip Alert' });
    await clipsChannel.send({ embeds: [embed] });
    console.log(`🎬 Clip posted to Discord by ${username}`);
  } catch(e) { console.error('Clip post error:', e.message); }
}

module.exports = { announceGoLive, alertSniper, postClip, notifyHealthAlert };
