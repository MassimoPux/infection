'use strict';
// Infection — game rules engine. Pure logic, no networking.
//
// The server holds every secret: levels, contaminated sites, who infected whom.
// Each phone only receives what its player is allowed to know (viewFor). A level 1
// player's phone gets exactly the same data as a healthy player's.
// Spectators (dead players) see everything.
const crypto = require('crypto');
const GROUP = require('./group');

// The same printed cards as False Colours and Thirst: "FC:" + one of these codes.
const SITE_CODES = [
  'S2ZSFHF6', 'SB5TMHSM', 'SYADG7M4', 'S29KT2S3', 'S585KCW6',
  'SZ9GRTQU', 'SR2ZPZ74', 'SBAB8HFH', 'SH7U7VSU', 'SFFM8VPJ',
  'SX3XQZAK', 'SC3DRYG2', 'SYCAHND5', 'SEZMY5SR', 'SRC9U8A2',
  'SKNHRJ46', 'SNKH3F6Q', 'S5Y7CP3N', 'SH8S8U6U', 'S25KQJTP',
  'SZHP59H8', 'S4UYBSSM', 'SQ3AHM66', 'S4C3RWD3', 'S9H4ZGMC',
  'SYACYQ5Q', 'S5M4UAC8', 'SBH5M8CT', 'SQKGDQXW', 'SJMKQTUM',
];
const QR_PREFIX = 'FC:';

// Settings the host can change in the lobby: [default, lowest, highest].
const SETTINGS = {
  sites: [10, 3, SITE_CODES.length], // the game uses Site 1 up to this one
  curePerPlayer: [2.5, 0.5, 10],
  levelMin: [3, 0.5, 15],       // minutes per level, normal strain
  firstMin: [6, 0.5, 30],       // minutes per level, first strain
  spread1: [5, 0, 100], spread2: [10, 0, 100], spread3: [25, 0, 100], spread4: [60, 0, 100], spread5: [95, 0, 100],
  trialEvery: [150, 60, 600],   // seconds
  trialCost: [3, 0, 10],
  suppressCost: [2, 0, 10],
  tasksPerSupply: [5, 1, 10],
  taintSec: [60, 0, 300],
  outbreak: [50, 0, 100],
  firstInfected: [0, 0, 3],     // 0 = automatic: 1, or 2 with 8+ players
};
const WHOLE = new Set(['sites', 'trialCost', 'suppressCost', 'tasksPerSupply', 'firstInfected']);
const defaults = () => Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v[0]]));

const FIXED = {
  minPlayers: 4, maxPlayers: 12,
  startSupplies: 3,
  points: [0, 1, 2, 3, 4, 4],
  kitChance: 0.05,
  taintLevel: 3,
  gatherMs: 60000,        // to reach a trial
  declareMs: 30000,
  taskMs: 75000,          // group task limit
  trialGapMs: 30000,      // at least this long between trials, so a vote can be called
  voteGatherMs: 30000, voteTalkMs: 60000, voteCastMs: 30000,
  soloMaxMs: 90000,
};
const FAST = 4;

const SOLO_NAMES = { pipette: 'Pipette', culture: 'Culture match', centrifuge: 'Centrifuge', vials: 'Label the vials', microscope: 'Microscope' };
const SOLO_TYPES = Object.keys(SOLO_NAMES);

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rint = (n) => crypto.randomInt(n);
const rand = () => crypto.randomInt(1e9) / 1e9;
const pick = (a) => a[rint(a.length)];
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rint(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const randStr = (n) => Array.from({ length: n }, () => ALPHA[rint(ALPHA.length)]).join('');
const newSecret = () => crypto.randomBytes(16).toString('hex');
const levelName = (l) => (l ? `level ${l}` : 'healthy');

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

class Game {
  constructor(code, now = Date.now()) {
    this.code = code;
    this.phase = 'lobby'; // lobby | running | over
    this.settings = defaults();
    this.fast = false;
    this.debug = false;
    this.botCount = 0;
    this.botsAuto = true;
    this.botVoteAt = 5;            // bots vote out known infected players at this level
    this.forcedFirst = new Set();  // debug: who starts infected
    this.siteNames = SITE_CODES.map(() => '');
    this.meetingSite = 1;
    this.players = new Map();
    this.sessions = new Map(); // secret -> player id
    this.hostId = null;
    this.touched = now;
    this.rand = rand;              // tests can replace this
    this.resetRound();
  }

  resetRound() {
    this.cure = 0; this.cureTarget = 0;
    this.supplies = 0; this.teamTasks = 0;
    this.taints = new Map();       // site -> { until, chance, by }
    this.trial = null; this.lastTrial = null; this.trialNo = 0;
    this.nextTrialAt = 0; this.lastGroup = null;
    this.vote = null; this.voteNo = 0; this.lastVote = null;
    this.events = []; this.nextEventId = 1;
    this.startedAt = null; this.result = null;
  }

  speed() { return this.fast ? FAST : 1; }
  levelMs(p) { return (p.first ? this.settings.firstMin : this.settings.levelMin) * 60000 / this.speed(); }
  trialMs() { return this.settings.trialEvery * 1000 / this.speed(); }
  chance(level) { return level ? this.settings['spread' + level] / 100 : 0; }

  // ---------- lobby ----------

  addPlayer(name, { bot = false, host = false } = {}) {
    if (this.phase !== 'lobby') fail('This game has already started.');
    name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) fail('Enter a name.');
    for (const p of this.players.values()) if (p.name.toLowerCase() === name.toLowerCase()) fail('That name is taken in this game.');
    if (this.players.size >= FIXED.maxPlayers) fail('This game is full.');
    let id;
    do { id = randStr(6); } while (this.players.has(id));
    const player = { id, name, bot };
    this.freshPlayer(player);
    this.players.set(id, player);
    if (host) this.hostId = id;
    const secret = newSecret();
    this.sessions.set(secret, id);
    return { secret, player };
  }

  freshPlayer(p) {
    Object.assign(p, {
      alive: true, briefed: false, diedAt: null, cause: null,
      level: 0, first: false, known: false, nextLevelAt: 0,
      infection: null,            // { by, how, at } for the replay
      kits: 0, tests: {}, suppressed: false, called: false,
      solo: null, lastSite: null, lastSolo: null,
      done: 0, failed: 0, wrong: 0, lies: 0,
      controlled: false, botNextAt: 0, liar: rand() < 0.5, outed: false,
    });
  }

  setSettings(o) {
    for (const [k, raw] of Object.entries(o || {})) {
      const s = SETTINGS[k];
      if (!s) fail('Unknown setting.');
      let v = Number(raw);
      if (raw === '' || !Number.isFinite(v)) fail('Enter a number.');
      if (WHOLE.has(k)) v = Math.round(v);
      this.settings[k] = Math.min(s[2], Math.max(s[1], v));
    }
    this.fitSites();
  }

  // The meeting place must be a site that is in the game. Names of unused sites are kept.
  fitSites() { if (this.meetingSite > this.settings.sites) this.meetingSite = 1; }
  siteNo(n) { n = Number(n); if (!(Number.isInteger(n) && n >= 1 && n <= this.settings.sites)) fail('That site is not being used in this game.'); return n; }
  setSiteName(n, name) { this.siteNames[this.siteNo(n) - 1] = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24); }

  setDebug(on) {
    this.debug = !!on;
    if (this.debug) return;
    this.fast = false; this.botsAuto = true; this.forcedFirst.clear();
    for (const p of [...this.players.values()]) if (p.bot) this.removePlayer(p.id);
  }

  removePlayer(id) {
    this.players.delete(id);
    this.forcedFirst.delete(id);
    for (const [s, pid] of this.sessions) if (pid === id) this.sessions.delete(s);
  }

  start(now) {
    if (this.phase !== 'lobby') fail('The game has already started.');
    const all = shuffle([...this.players.values()]);
    const min = this.debug ? 2 : FIXED.minPlayers;
    if (all.length < min) fail(`You need at least ${min} players.`);
    this.resetRound();
    for (const p of all) { this.freshPlayer(p); p.botNextAt = now + 5000 + rint(40000); }
    this.phase = 'running';
    this.startedAt = now;
    this.supplies = FIXED.startSupplies;
    this.cureTarget = this.settings.curePerPlayer * all.length;
    this.nextTrialAt = now + this.trialMs();
    this.event(now, 'start', 'The outbreak begins. Someone is already infected, and nobody knows who.', true);
    const count = Math.min(all.length - 1, this.settings.firstInfected || (all.length >= 8 ? 2 : 1));
    const forced = all.filter((p) => this.forcedFirst.has(p.id)).slice(0, all.length - 1);
    for (const p of forced.length ? forced : all.slice(0, count)) this.infect(p, now, { how: 'the first strain', first: true });
  }

  backToLobby() {
    if (this.phase !== 'over') fail('The game is still running.');
    this.phase = 'lobby';
    this.resetRound();
    for (const p of this.players.values()) this.freshPlayer(p);
  }

  // ---------- helpers ----------

  label(n) { return this.siteNames[n - 1] || `Site ${n}`; }
  get(id) { return this.players.get(id); }
  nm(id) { return this.get(id)?.name || '?'; }
  playerId(secret) { return this.sessions.get(secret); }
  living() { return [...this.players.values()].filter((p) => p.alive); }
  healthy() { return this.living().filter((p) => !p.level); }
  infected() { return this.living().filter((p) => p.level); }

  // pub: shown to everyone. to: private recipients. Everything goes in the replay.
  event(now, kind, text, pub, extra = {}) {
    const e = { id: this.nextEventId++, t: now - (this.startedAt || now), kind, text, pub, ...extra };
    this.events.push(e);
    if (this.events.length > 3000) this.events.shift();
    return e;
  }
  tell(now, p, text) { return this.event(now, 'private', text, false, { to: [p.id] }); }

  requireLiving(p) {
    if (this.phase !== 'running') fail('The game is not running.');
    if (!p.alive) fail('You are dead. You can only watch.');
  }
  requireNoVote() { if (this.vote) fail('Everything is paused for the vote.'); }

  // ---------- infection ----------

  infect(p, now, { by = null, how, first = false }) {
    if (!p.alive || p.level) return false;
    Object.assign(p, { level: 1, first, known: false, infection: { by: by && by.id, how, at: now - this.startedAt } });
    p.nextLevelAt = now + this.levelMs(p);
    this.event(now, 'infect', `${p.name} was infected${by ? ` by ${by.name}` : ''} (${how}).`, false);
    return true;
  }

  // Someone else can't tell: only the player is told, and never at level 1.
  levelUp(p, now) {
    if (p.level >= 5) return this.dieOfDisease(p, now);
    p.level++;
    p.nextLevelAt += this.levelMs(p);
    const firstTime = !p.known;
    p.known = true;
    this.event(now, 'level', `${p.name} reached level ${p.level}.`, false);
    this.tell(now, p, firstTime ? `You are infected. You are at level ${p.level}.` : `Your infection has grown to level ${p.level}.${p.level === 5 ? ' You don\'t have long.' : ''}`);
  }

  die(p, now, cause) {
    p.alive = false; p.cause = cause; p.diedAt = now - this.startedAt; p.solo = null;
    if (this.trial && this.trial.members.includes(p.id)) this.cancelTrial(now, `${p.name} is dead`);
  }

  dieOfDisease(p, now) {
    this.event(now, 'death', `${p.name} has died of the disease. Everyone healthy may have been exposed.`, true);
    this.die(p, now, 'disease');
    for (const h of this.healthy()) if (this.rand() < this.settings.outbreak / 100) this.infect(h, now, { by: p, how: 'deadly outbreak' });
  }

  // Ends the game if nobody healthy is left, or starts a new case if nobody is infected.
  settle(now) {
    if (this.phase !== 'running') return;
    if (this.healthy().length && !this.infected().length) this.infect(pick(this.healthy()), now, { how: 'a new case' });
    if (!this.healthy().length) this.end(now, 'disease', 'Nobody healthy is left alive.');
  }

  end(now, winner, text) {
    if (this.phase !== 'running') return;
    this.phase = 'over';
    this.trial = null; this.vote = null;
    for (const p of this.players.values()) p.solo = null;
    this.result = { winner, text, at: now - this.startedAt };
    this.event(now, 'over', winner === 'cure' ? `The cure is complete. ${text}` : `The disease wins. ${text}`, true);
  }

  // ---------- sites and solo tasks ----------

  parseCode(raw) {
    let code = String(raw || '').trim().toUpperCase();
    if (code.startsWith(QR_PREFIX)) code = code.slice(QR_PREFIX.length);
    const i = SITE_CODES.indexOf(code);
    if (i < 0) fail('That is not one of the site codes.');
    return i + 1;
  }

  openSite(p, n, now) {
    this.requireLiving(p); this.requireNoVote();
    n = this.siteNo(n);
    const t = this.trial;
    if (t && t.members.includes(p.id)) {
      if (t.stage !== 'gather' || t.present.has(p.id)) fail('Stay with your trial.');
      if (n === t.site) {
        p.solo = null;
        t.present.add(p.id);
        if (t.present.size === t.members.length) this.beginDeclare(now);
        return { trial: true };
      }
    }
    if (p.solo && p.solo.startedAt) fail('Finish the task you are on first.');
    if (p.lastSite === n) fail('You were just here. Do a task at another site first.');
    const type = pick(SOLO_TYPES.filter((x) => x !== p.lastSolo));
    p.solo = { site: n, type, startedAt: null, puzzle: makeSolo(type) };
    return { solo: true };
  }

  // Contact with the site happens the moment a task starts.
  startSolo(p, now) {
    this.requireLiving(p); this.requireNoVote();
    const s = p.solo;
    if (!s) fail('Scan a site first.');
    if (!s.startedAt) {
      s.startedAt = now;
      p.lastSite = s.site; p.lastSolo = s.type;
      const taint = this.taints.get(s.site);
      if (!p.level && taint && taint.until > now && this.rand() < taint.chance) {
        this.infect(p, now, { by: this.get(taint.by), how: `contamination at ${this.label(s.site)}` });
      } else if (p.level >= FIXED.taintLevel && this.settings.taintSec) {
        this.taints.set(s.site, { until: now + this.settings.taintSec * 1000 / this.speed(), chance: this.chance(p.level), by: p.id });
        this.event(now, 'taint', `${p.name} contaminated ${this.label(s.site)}.`, false);
      }
      this.settle(now);
    }
    return { type: s.type, puzzle: s.puzzle };
  }

  submitSolo(p, answer, now) {
    this.requireLiving(p);
    const s = p.solo;
    if (!s || !s.startedAt) fail('That task is no longer running.');
    return this.finishSolo(p, checkSolo(s.type, s.puzzle, answer), now);
  }

  finishSolo(p, ok, now) {
    p.solo = null;
    if (!ok) { p.failed++; return { ok: false }; }
    p.done++;
    this.teamTasks++;
    let supply = false; let kit = false;
    if (this.teamTasks % this.settings.tasksPerSupply === 0) { this.supplies++; supply = true; }
    if (this.rand() < FIXED.kitChance) { p.kits++; kit = true; }
    return { ok: true, supply, kit };
  }

  // ---------- items ----------

  useKit(p, targetId, now) {
    this.requireLiving(p); this.requireNoVote();
    const q = this.get(targetId);
    if (!q || !q.alive) fail('Choose a living player.');
    if (!p.kits) fail('You have no test kit.');
    p.kits--;
    const infected = !!q.level;
    p.tests[q.id] = { infected, at: now };
    if (infected && q === p) p.known = true;
    this.event(now, 'test', `${p.name} tested ${q === p ? 'themselves' : q.name}: ${infected ? 'infected' : 'not infected'}.`, false);
    const text = `Test: ${q === p ? 'you are' : `${q.name} is`} ${infected ? 'infected' : 'not infected'}.`;
    this.tell(now, p, text);
    return text;
  }

  suppress(p, now) {
    this.requireLiving(p); this.requireNoVote();
    if (!p.known || p.level < 2) fail('You can only take a suppressant from level 2.');
    if (p.suppressed) fail('You have already used your suppressant.');
    if (this.frozen(p)) fail('Wait until the trial is over.');
    if (this.supplies < this.settings.suppressCost) fail('There are not enough supplies.');
    this.supplies -= this.settings.suppressCost;
    p.suppressed = true;
    p.level--;
    p.nextLevelAt = now + this.levelMs(p);
    this.event(now, 'supplies', `${this.settings.suppressCost} supplies have been used by someone.`, true);
    this.event(now, 'suppress', `${p.name} took a suppressant and dropped to level ${p.level}.`, false);
    return `You are now at level ${p.level}.`;
  }

  // ---------- cure trials ----------

  // From declaring until the results, the members' levels can't change.
  frozen(p) { return !!this.trial && this.trial.stage !== 'gather' && this.trial.members.includes(p.id); }

  callTrial(now, force = null) {
    this.nextTrialAt = now + this.trialMs();
    const alive = this.living();
    if (alive.length < 2) return false;
    if (this.supplies < this.settings.trialCost) {
      this.event(now, 'skipped', `No trial: the group needs ${this.settings.trialCost} supplies and has ${this.supplies}.`, true);
      return true;
    }
    this.supplies -= this.settings.trialCost;
    const human = force && force.with ? alive.filter((p) => p.id === force.with) : [];
    const members = [...human, ...shuffle(alive.filter((p) => !human.includes(p)))].slice(0, 3);
    const kinds = Object.keys(GROUP).filter((k) => k !== this.lastGroup);
    this.trial = {
      id: ++this.trialNo, site: 1 + rint(this.settings.sites), required: 1 + rint(3),
      members: members.map((p) => p.id), present: new Set(), decl: new Map(),
      stage: 'gather', deadline: now + FIXED.gatherMs, type: (force && force.type) || pick(kinds),
      g: null, frozenAt: 0, bots: {},
    };
    this.lastGroup = this.trial.type;
    const t = this.trial;
    this.event(now, 'trial', `Cure trial at ${this.label(t.site)}: ${members.map((p) => p.name).join(', ')}. Needs a level ${t.required} or higher.`, true);
    return true;
  }

  closeTrial(now) {
    const t = this.trial;
    if (t.frozenAt) for (const id of t.members) this.get(id).nextLevelAt += now - t.frozenAt;
    this.trial = null;
    this.nextTrialAt = Math.max(this.nextTrialAt, now + FIXED.trialGapMs);
  }

  cancelTrial(now, why) {
    const t = this.trial;
    this.lastTrial = { id: t.id, site: t.site, members: t.members, cancelled: why };
    this.closeTrial(now);
    this.event(now, 'cancelled', `The trial at ${this.label(t.site)} was cancelled: ${why}. Its supplies are lost.`, true);
  }

  beginDeclare(now) {
    const t = this.trial;
    t.stage = 'declare'; t.deadline = now + FIXED.declareMs; t.frozenAt = now;
  }

  declare(p, level, now) {
    this.requireLiving(p);
    const t = this.trial;
    if (!t || t.stage !== 'declare' || !t.members.includes(p.id)) fail('You are not declaring right now.');
    level = Number(level);
    if (!(Number.isInteger(level) && level >= 0 && level <= 5)) fail('Choose a level.');
    if (t.decl.has(p.id)) fail('You have already declared.');
    t.decl.set(p.id, level);
    if (t.decl.size < t.members.length) return;
    this.event(now, 'declared', `Declared: ${t.members.map((id) => `${this.nm(id)} ${levelName(t.decl.get(id))}`).join(', ')}.`, true);
    t.stage = 'task'; t.deadline = now + FIXED.taskMs;
    t.g = GROUP[t.type].init(this, t, now);
  }

  groupAction(p, data, now) {
    this.requireLiving(p);
    const t = this.trial;
    if (!t || t.stage !== 'task' || !t.members.includes(p.id)) fail('You are not in a trial task.');
    const done = GROUP[t.type].act(this, t, p, data || {}, now);
    if (done !== undefined) this.finishTrial(done, now);
  }

  finishTrial(ok, now) {
    const t = this.trial;
    const members = t.members.map((id) => this.get(id));
    const wrongs = members.filter((p) => t.decl.get(p.id) !== p.level);
    for (const p of wrongs) {
      p.wrong++;
      if (p.known || t.decl.get(p.id) !== 0) p.lies++;
      this.event(now, 'wrong', `${p.name} declared ${levelName(t.decl.get(p.id))} but was ${levelName(p.level)}${p.known ? '' : ' (and may not have known)'}.`, false);
    }
    for (const p of members) if (p.level >= 2 && t.decl.get(p.id) === p.level) p.outed = true;
    const missed = !members.some((p) => p.level >= t.required);
    let points = ok ? members.reduce((s, p) => s + FIXED.points[p.level], 0) : 0;
    if (wrongs.length) points /= 2;
    if (missed) points /= 2;
    this.cure += points;
    this.lastTrial = {
      id: t.id, site: t.site, members: t.members, ok, points, wrong: wrongs.length > 0, missed, required: t.required,
      decl: t.members.map((id) => t.decl.get(id)),
    };
    this.closeTrial(now);
    this.event(now, ok ? 'trialdone' : 'trialfail', [
      ok ? `Trial finished: +${points} cure.` : 'The trial task failed: no cure points.',
      wrongs.length ? 'At least one declaration was wrong.' : 'Every declaration was right.',
      missed ? `Nobody was level ${t.required} or higher.` : '',
    ].filter(Boolean).join(' '), true);
    if (this.cure >= this.cureTarget) return this.end(now, 'cure', 'Everyone still alive survives.');
    const sick = members.filter((p) => p.level);
    for (const h of members.filter((p) => !p.level)) {
      for (const s of sick) if (this.rand() < this.chance(s.level)) { this.infect(h, now, { by: s, how: 'cure trial' }); break; }
    }
    this.settle(now);
  }

  // ---------- voting ----------

  callVote(p, targetId, now) {
    this.requireLiving(p);
    if (this.vote) fail('A vote is already running.');
    if (this.trial) fail('Wait until the trial is over.');
    if (p.called) fail('You have already called your one vote.');
    const q = this.get(targetId);
    if (!q || !q.alive || q === p) fail('Choose another living player.');
    p.called = true;
    for (const x of this.players.values()) x.solo = null;
    this.vote = {
      id: ++this.voteNo, caller: p.id, target: q.id, stage: 'gather', startedAt: now,
      here: new Set(), ready: new Set(), votes: new Map(), deadline: now + FIXED.voteGatherMs, bots: {},
    };
    this.event(now, 'vote', `${p.name} has called a vote on ${q.name}. Everyone to ${this.label(this.meetingSite)}. The game is paused.`, true);
  }

  voteAction(p, a, now) {
    this.requireLiving(p);
    const v = this.vote;
    if (!v) fail('There is no vote.');
    if (a.move === 'here' && v.stage === 'gather') v.here.add(p.id);
    else if (a.move === 'ready' && v.stage === 'talk') v.ready.add(p.id);
    else if (a.move === 'cast' && v.stage === 'cast') v.votes.set(p.id, !!a.yes);
    else fail('That part of the vote is over.');
    this.stepVote(now);
  }

  stepVote(now) {
    const v = this.vote;
    const n = this.living().length;
    const late = now >= v.deadline;
    if (v.stage === 'gather' && (late || v.here.size >= n)) { v.stage = 'talk'; v.deadline = now + FIXED.voteTalkMs; return true; }
    if (v.stage === 'talk' && (late || v.ready.size >= n)) { v.stage = 'cast'; v.deadline = now + FIXED.voteCastMs; return true; }
    if (v.stage === 'cast' && (late || v.votes.size >= n)) { this.finishVote(now); return true; }
    return false;
  }

  finishVote(now) {
    const v = this.vote;
    const q = this.get(v.target);
    const n = this.living().length;
    const yes = [...v.votes.values()].filter(Boolean).length;
    const out = yes > n / 2;
    this.vote = null;
    this.shift(now - v.startedAt);
    this.lastVote = { id: v.id, target: q.id, yes, of: n, out, level: out ? q.level : null };
    if (out) {
      this.event(now, 'death', `${q.name} was voted out, ${yes} of ${n}. They were ${q.level ? `infected, level ${q.level}` : 'healthy'}.`, true);
      this.die(q, now, 'vote');
      this.settle(now);
    } else this.event(now, 'spared', `${q.name} was spared: ${yes} of ${n} voted to remove them.`, true);
  }

  // A vote pauses every clock.
  shift(ms) {
    for (const p of this.living()) { p.nextLevelAt += ms; p.botNextAt += ms; }
    for (const t of this.taints.values()) t.until += ms;
    this.nextTrialAt += ms;
  }

  // ---------- clock ----------

  tick(now) {
    if (this.phase !== 'running') return false;
    let changed = false;
    if (this.vote) {
      this.voteBots(now);
      return this.vote ? this.stepVote(now) || this.botMoved : true;
    }
    for (const p of this.living()) {
      if (this.phase !== 'running') return true;
      if (p.solo && p.solo.startedAt && now - p.solo.startedAt > FIXED.soloMaxMs) { p.solo = null; p.failed++; changed = true; }
      if (p.alive && p.level && !this.frozen(p) && now >= p.nextLevelAt) { this.levelUp(p, now); this.settle(now); changed = true; }
    }
    for (const [n, t] of this.taints) if (t.until <= now) { this.taints.delete(n); changed = true; }
    if (this.phase !== 'running') return true;
    const t = this.trial;
    if (t) {
      changed = this.trialBots(now) || changed;
      if (this.trial === t && now >= t.deadline) {
        const missing = (set) => t.members.filter((id) => !set.has(id)).map((id) => this.nm(id)).join(' and ');
        if (t.stage === 'gather') this.cancelTrial(now, `${missing(t.present)} didn't arrive`);
        else if (t.stage === 'declare') this.cancelTrial(now, `${missing(t.decl)} didn't declare`);
        else this.finishTrial(false, now);
        changed = true;
      } else if (this.trial === t && t.stage === 'task') {
        const done = GROUP[t.type].tick(this, t, now);
        if (done !== undefined && done !== 'changed') this.finishTrial(done, now);
        if (done !== undefined) changed = true;
      }
    } else if (now >= this.nextTrialAt) changed = this.callTrial(now) || changed;
    if (this.phase === 'running' && this.botsAuto && !this.vote) changed = this.tickBots(now) || changed;
    return changed || this.phase !== 'running';
  }

  // ---------- bots (debug) ----------

  // Does this once `ms` (roughly) after first being asked about it.
  after(store, key, now, ms) {
    if (!store[key]) store[key] = now + ms * (0.6 + rand() * 0.8);
    return now >= store[key];
  }
  isBot(id) { const p = this.get(id); return p.bot && !p.controlled; }

  // Bots always play their part in trials and votes, even when idle.
  trialBots(now) {
    const t = this.trial;
    let moved = false;
    for (const id of t.members) {
      if (this.trial !== t || !this.isBot(id)) continue;
      const p = this.get(id);
      if (t.stage === 'gather' && !t.present.has(id) && this.after(t.bots, 'g' + id, now, 9000)) { p.solo = null; this.openSite(p, t.site, now); moved = true; }
      else if (t.stage === 'declare' && !t.decl.has(id) && this.after(t.bots, 'd' + id, now, 4000)) {
        const honest = p.known ? p.level : 0;
        this.declare(p, p.liar && p.level >= 3 && !p.outed ? 0 : honest, now); moved = true;
      } else if (t.stage === 'task') {
        const a = GROUP[t.type].bot(this, t, p, now);
        if (a) { this.groupAction(p, a, now); moved = true; }
      }
    }
    return moved;
  }

  voteBots(now) {
    const v = this.vote;
    this.botMoved = false;
    const q = this.get(v.target);
    for (const p of this.living()) {
      if (this.vote !== v || !this.isBot(p.id)) continue;
      const done = { gather: v.here, talk: v.ready, cast: v.votes }[v.stage];
      if (done.has(p.id) || !this.after(v.bots, v.stage + p.id, now, 5000)) continue;
      const a = v.stage === 'gather' ? { move: 'here' } : v.stage === 'talk' ? { move: 'ready' }
        : { move: 'cast', yes: p !== q && (q.outed && q.level >= this.botVoteAt ? rand() < 0.95 : rand() < 0.15) };
      this.voteAction(p, a, now);
      this.botMoved = true;
    }
  }

  tickBots(now) {
    let moved = false;
    for (const p of this.living()) {
      if (this.phase !== 'running' || this.vote) return true;
      if (!p.alive || !p.bot || p.controlled || now < p.botNextAt) continue;
      if (this.trial && this.trial.members.includes(p.id)) continue;
      moved = true;
      p.botNextAt = now + 40000 + rint(40000);
      if (p.known && p.level >= 4 && !p.suppressed && (p.liar || p.level === 5) && this.supplies >= this.settings.suppressCost) { this.suppress(p, now); continue; }
      if (p.kits) {
        const q = pick(this.living().filter((x) => x !== p));
        this.useKit(p, q.id, now);
        if (q.level) q.outed = true;
      }
      const threat = this.living().find((q) => q !== p && q.outed && q.level >= this.botVoteAt);
      if (threat && !this.trial && !p.called) { this.callVote(p, threat.id, now); return true; }
      let n; do { n = 1 + rint(this.settings.sites); } while (n === p.lastSite);
      p.solo = null;
      this.openSite(p, n, now); this.startSolo(p, now);
      if (this.phase === 'running') this.finishSolo(p, rand() < 0.93, now);
    }
    return moved;
  }

  // ---------- requests from phones ----------

  handle(secret, a, now) {
    const p = this.get(this.sessions.get(secret));
    if (!p) fail('You are not in this game.');
    this.touched = now;
    const needHost = () => { if (p.id !== this.hostId) fail('Only the host can do that.'); };
    const needLobby = () => { if (this.phase !== 'lobby') fail('Only in the lobby.'); };
    const needDebug = () => { if (!this.debug) fail('Debug mode only.'); };
    const all = { broadcast: true };
    switch (a.type) {
      case 'settings': needHost(); needLobby(); this.setSettings(a.values); return all;
      case 'resetSettings': needHost(); needLobby(); this.settings = { ...defaults(), sites: this.settings.sites }; return all;
      case 'siteName': needHost(); needLobby(); this.setSiteName(a.site, a.name); return all;
      case 'meetingSite': needHost(); needLobby(); this.meetingSite = this.siteNo(a.site); return all;
      case 'debug': needHost(); needLobby(); this.setDebug(a.on); return all;
      case 'fast': needHost(); needLobby(); needDebug(); this.fast = !!a.on; return all;
      case 'addBot': needHost(); needLobby(); needDebug(); this.addPlayer(`Bot ${++this.botCount}`, { bot: true }); return all;
      case 'forceFirst': needHost(); needLobby(); needDebug(); if (!this.get(a.id)) fail('No such player.'); if (a.on) this.forcedFirst.add(a.id); else this.forcedFirst.delete(a.id); return all;
      case 'kick': needHost(); needLobby(); if (a.id === this.hostId) fail('You can\'t remove yourself.'); this.removePlayer(a.id); return all;
      case 'start': needHost(); this.start(now); return all;
      case 'lobby': needHost(); this.backToLobby(); return all;
      case 'briefed': p.briefed = true; return all;
      case 'scan': return { ...all, reply: this.openSite(p, this.parseCode(a.code), now) };
      case 'startSolo': return { ...all, reply: this.startSolo(p, now) };
      case 'submitSolo': return { ...all, reply: this.submitSolo(p, a.answer, now) };
      case 'leaveSolo': if (p.solo && p.solo.startedAt) p.failed++; p.solo = null; return all;
      case 'useKit': return { ...all, message: this.useKit(p, a.target, now) };
      case 'suppress': return { ...all, message: this.suppress(p, now) };
      case 'declare': this.declare(p, a.level, now); return all;
      case 'group': this.groupAction(p, a.data, now); return all;
      case 'callVote': this.callVote(p, a.target, now); return all;
      case 'vote': this.voteAction(p, a, now); return all;
      case 'dropPlayer': { // someone had to leave or their phone died
        needHost();
        const q = this.get(a.id);
        if (this.phase !== 'running' || !q || !q.alive) fail('Choose a living player.');
        if (this.vote) fail('Wait until the vote is over.');
        this.event(now, 'death', `${q.name} has left the game.`, true);
        this.die(q, now, 'left');
        this.settle(now);
        return all;
      }
      case 'debugScan': needDebug(); return { ...all, reply: this.openSite(p, a.site, now) };
      case 'debugAuto': needHost(); needDebug(); this.botsAuto = !!a.on; return all;
      case 'debugAs': {
        needHost(); needDebug();
        const q = this.get(a.id);
        if (!q || !q.bot) fail('You can only play as a bot.');
        q.controlled = true; q.briefed = true;
        return { ...all, reply: { secret: [...this.sessions].find(([, id]) => id === q.id)[0] } };
      }
      case 'debugRelease': needDebug(); if (!p.bot) fail('Debug mode only.'); p.controlled = false; p.botNextAt = now + 5000; return all;
      case 'debugCmd': needHost(); needDebug(); this.debugCmd(p, a, now); return all;
      default: fail('Unknown action.');
    }
  }

  debugCmd(p, a, now) {
    if (this.phase !== 'running') fail('The game is not running.');
    if (this.vote) fail('Wait until the vote is over.');
    const q = this.get(a.id);
    if (['level', 'kit', 'kill', 'botVote'].includes(a.cmd) && (!q || !q.alive)) fail('Choose a living player.');
    switch (a.cmd) {
      case 'trial':
        if (this.trial) fail('A trial is already running.');
        if (a.groupType && !GROUP[a.groupType]) fail('Unknown task.');
        this.supplies += this.settings.trialCost;
        this.callTrial(now, { type: a.groupType, with: p.alive ? p.id : null });
        break;
      case 'supplies': this.supplies += 5; break;
      case 'cure': this.cure = Math.min(this.cureTarget - 0.5, this.cure + 5); break;
      case 'kit': q.kits++; break;
      case 'kill': this.dieOfDisease(q, now); break;
      case 'botVote': {
        const b = this.living().find((x) => x.bot && !x.called && x !== q);
        if (!b) fail('No bot can call a vote.');
        this.callVote(b, q.id, now); break;
      }
      case 'level': {
        if (this.frozen(q)) fail('Wait until the trial is over.');
        const l = Number(a.value);
        if (!(l >= 0 && l <= 5)) fail('Choose a level.');
        if (!l) Object.assign(q, { level: 0, known: false, infection: null });
        else {
          if (!q.level) this.infect(q, now, { how: 'debug' });
          q.level = l; q.known = l >= 2; q.nextLevelAt = now + this.levelMs(q);
        }
        break;
      }
      default: fail('Unknown debug command.');
    }
    this.settle(now);
  }

  // ---------- what each phone may see ----------

  seesEverything(secret) {
    const p = this.get(this.sessions.get(secret));
    return !!p && (!p.alive || (this.debug && p.id === this.hostId));
  }

  viewFor(secret, now = Date.now()) {
    const p = this.get(this.sessions.get(secret));
    if (!p) return null;
    const over = this.phase === 'over';
    const running = this.phase === 'running';
    const full = over || (running && this.seesEverything(secret));
    const v = {
      game: this.code, now, phase: this.phase, isHost: p.id === this.hostId, debug: this.debug,
      siteNames: this.siteNames.slice(0, this.settings.sites), meetingSite: this.meetingSite, settings: this.settings,
      points: FIXED.points,
      me: { id: p.id, name: p.name, alive: p.alive },
      players: [...this.players.values()].map((q) => {
        const o = { id: q.id, name: q.name, alive: q.alive, host: q.id === this.hostId, bot: q.bot };
        if (!q.alive) { o.cause = q.cause; if (q.cause === 'vote') o.level = q.level; if (q.cause === 'disease') o.level = 5; }
        if (full) Object.assign(o, { level: q.level, known: q.known, first: q.first, kits: q.kits, suppressed: q.suppressed, infection: q.infection && { ...q.infection, by: q.infection.by && this.nm(q.infection.by) } });
        if (over) Object.assign(o, { done: q.done, wrong: q.wrong, lies: q.lies, diedAt: q.diedAt });
        if (running && this.debug && p.id === this.hostId) o.controlled = q.controlled;
        if (this.phase === 'lobby' && this.debug) o.forced = this.forcedFirst.has(q.id);
        return o;
      }),
    };
    if (this.phase === 'lobby') {
      return { ...v, fast: this.fast, minPlayers: this.debug ? 2 : FIXED.minPlayers, limits: SETTINGS };
    }
    Object.assign(v, {
      startedAt: this.startedAt, cure: this.cure, cureTarget: this.cureTarget,
      supplies: this.supplies, taskProgress: this.teamTasks % this.settings.tasksPerSupply,
      feed: this.events.filter((e) => e.pub).slice(-40),
      lastTrial: this.lastTrial, lastVote: this.lastVote,
    });
    if (over) return { ...v, result: this.result, timeline: this.events.filter((e) => e.kind !== 'private') };
    v.nextTrialAt = this.nextTrialAt;
    const t = this.trial;
    if (t) {
      const mine = p.alive && t.members.includes(p.id);
      v.trial = {
        id: t.id, site: t.site, required: t.required, members: t.members, present: [...t.present], stage: t.stage, deadline: t.deadline,
        declared: [...t.decl.keys()], decl: t.stage === 'task' ? t.members.map((id) => t.decl.get(id)) : null, mine,
      };
      if (t.stage === 'task') { v.trial.type = t.type; v.trial.name = GROUP[t.type].name; if (mine) v.trial.g = GROUP[t.type].view(this, t, p); }
    }
    const vt = this.vote;
    if (vt) {
      v.vote = {
        id: vt.id, caller: vt.caller, target: vt.target, stage: vt.stage, deadline: vt.deadline, need: Math.floor(this.living().length / 2) + 1,
        total: this.living().length, here: [...vt.here], ready: vt.ready.size, cast: vt.votes.size,
        mine: { here: vt.here.has(p.id), ready: vt.ready.has(p.id), cast: vt.votes.has(p.id) },
      };
    }
    if (full) Object.assign(v, {
      taints: [...this.taints].map(([site, x]) => ({ site, until: x.until, by: this.nm(x.by) })),
      events: this.events.filter((e) => e.kind !== 'private').slice(-150),
    });
    if (this.debug && p.id === this.hostId) v.botsAuto = this.botsAuto;
    if (!p.alive) return { ...v, spectator: true };
    // A level 1 player who hasn't been tested gets the same data as a healthy one.
    Object.assign(v.me, {
      briefed: p.briefed, level: p.known ? p.level : null, kits: p.kits, suppressed: p.suppressed, called: p.called,
      lastSite: p.lastSite, tests: p.tests,
      solo: p.solo && { site: p.solo.site, type: p.solo.type, name: SOLO_NAMES[p.solo.type], started: !!p.solo.startedAt },
    });
    v.inbox = this.events.filter((e) => e.to && e.to.includes(p.id)).slice(-20);
    return v;
  }

  printCards() { return { prefix: QR_PREFIX, sites: SITE_CODES.slice(0, this.settings.sites).map((code, i) => ({ n: i + 1, code })) }; }
}

// ---------- solo tasks ----------

function makeSolo(type) {
  if (type === 'pipette') return { rounds: [26, 20, 15].map((w) => ({ width: w, start: 5 + rint(90 - w), speed: 0.9 + rand() * 0.5 })), limitMs: 30000 };
  if (type === 'culture') {
    const pattern = () => shuffle([...Array(16).keys()]).slice(0, 6).sort((a, b) => a - b);
    const near = (p) => { // move one colony
      const off = [...Array(16).keys()].filter((x) => !p.includes(x));
      const q = p.slice(); q[rint(6)] = pick(off); return q.sort((a, b) => a - b);
    };
    return { showMs: 3000, rounds: [0, 1].map(() => {
      const right = pattern(); const seen = new Set([String(right)]); const opts = [right];
      while (opts.length < 4) { const o = near(right); if (!seen.has(String(o))) { seen.add(String(o)); opts.push(o); } }
      shuffle(opts); return { pattern: right, options: opts, answer: opts.indexOf(right) };
    }) };
  }
  if (type === 'centrifuge') return { holdMs: 12000, wobble: rand() * 6.28 };
  if (type === 'vials') { const s = new Set(); while (s.size < 9) s.add(10 + rint(90)); return { vials: shuffle([...s]), limitMs: 20000 }; }
  return { rounds: [16, 25, 36].map((n) => ({ n, odd: rint(n), kind: rint(3) })), limitMs: 25000 };
}

function checkSolo(type, z, a) {
  if (type === 'pipette') return Array.isArray(a) && a.length === 3 && z.rounds.every((r, i) => a[i] >= r.start - 1 && a[i] <= r.start + r.width + 1);
  if (type === 'culture') return Array.isArray(a) && z.rounds.every((r, i) => a[i] === r.answer);
  if (type === 'centrifuge') return a === true;
  if (type === 'vials') return Array.isArray(a) && String(a) === String(z.vials.slice().sort((x, y) => x - y));
  return Array.isArray(a) && z.rounds.every((r, i) => a[i] === r.odd);
}

module.exports = { Game, GameError, SITE_CODES, SETTINGS, FIXED, makeSolo, checkSolo };
