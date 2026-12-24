'use strict';
const assert = require('assert');
const { Game, SITE_CODES, makeSolo, checkSolo } = require('../game');
const { play } = require('./balance');

let bad = 0;
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { bad++; console.error('FAIL ' + name + '\n', e); } }

const MIN = 60000;
// A running game where only player 0 is infected, and every chance roll fails unless g.rand is changed.
function setup(n = 6, settings = {}) {
  const g = new Game('1234', 0);
  const p = []; const s = [];
  for (let i = 0; i < n; i++) { const r = g.addPlayer('P' + i, { host: !i }); p.push(r.player); s.push(r.secret); }
  g.setSettings(settings);
  g.start(0);
  g.rand = () => 0.999;
  for (const q of p) Object.assign(q, { level: 0, first: false, known: false, infection: null });
  g.infect(p[0], 0, { how: 'test', first: true });
  const set = (i, l, now = 0) => Object.assign(p[i], { level: l, known: l >= 2, nextLevelAt: now + 100 * MIN });
  return { g, p, s, set };
}
function trial(g, ids, { required = 1, type = 'sync', now = 0 } = {}) {
  g.callTrial(now, { type });
  Object.assign(g.trial, { members: ids, required });
  return g.trial;
}
function run(g, p, idx, decl, opt = {}) {
  const t = trial(g, idx.map((i) => p[i].id), opt);
  for (const i of idx) g.openSite(p[i], t.site, 1000);
  idx.forEach((i, k) => g.declare(p[i], decl[k], 2000));
  if (opt.fail) return g.finishTrial(false, 3000);
  g.finishTrial(true, 3000);
}

test('first infected: 1 below 8 players, 2 from 8', () => {
  for (const [n, want] of [[6, 1], [7, 1], [8, 2], [9, 2]]) {
    const g = new Game('1', 0); for (let i = 0; i < n; i++) g.addPlayer('p' + i); g.start(0);
    assert.strictEqual(g.infected().length, want); assert.ok(g.infected().every((q) => q.first && q.level === 1));
    assert.strictEqual(g.cureTarget, 2.5 * n); assert.strictEqual(g.supplies, 3);
  }
});
test('10 sites by default, 3 to 30 by choice, and only those can be used', () => {
  const { g, p, s } = setup(); assert.strictEqual(g.viewFor(s[0]).siteNames.length, 10); assert.strictEqual(g.printCards().sites.length, 10);
  assert.strictEqual(g.parseCode('FC:SX3XQZAK'), 11); assert.throws(() => g.openSite(p[1], 11, 0), /not being used/);
  const x = setup(6, { sites: 30 }); assert.strictEqual(x.g.parseCode('FC:SJMKQTUM'), 30); x.g.openSite(x.p[1], 30, 0); assert.strictEqual(x.p[1].solo.site, 30);
  const seen = new Set(); for (let i = 0; i < 900; i++) { x.g.supplies = 3; x.g.callTrial(0); seen.add(x.g.trial.site); x.g.trial = null; } assert.strictEqual(seen.size, 30);
  const l = new Game('1', 0); l.setSettings({ sites: 99 }); assert.strictEqual(l.settings.sites, 30); l.setSiteName(25, 'Shed'); l.meetingSite = 25;
  l.setSettings({ sites: 12 }); assert.strictEqual(l.meetingSite, 1); l.setSettings({ sites: 30 }); assert.strictEqual(l.label(25), 'Shed');
});
test('the host can choose how many start infected', () => {
  for (const n of [1, 2, 3]) {
    const g = new Game('1', 0); for (let i = 0; i < 9; i++) g.addPlayer('p' + i);
    g.setSettings({ firstInfected: n }); g.start(0); assert.strictEqual(g.infected().length, n);
  }
});
test('first strain takes 6 minutes a level, normal strain 3, and death follows level 5', () => {
  const { g, p } = setup(6, { trialEvery: 600, outbreak: 0 });
  g.nextTrialAt = 1e12;
  g.infect(p[1], 0, { how: 'test' });
  const at = (m) => { for (let t = g.clock || 0; t <= m * MIN; t += 1000) g.tick(t); g.clock = m * MIN; };
  at(3); assert.deepStrictEqual([p[0].level, p[1].level], [1, 2]);
  at(6); assert.deepStrictEqual([p[0].level, p[1].level], [2, 3]);
  at(14.9); assert.deepStrictEqual([p[0].level, p[1].level, p[1].alive], [3, 5, true]);
  at(15); assert.strictEqual(p[1].alive, false); assert.strictEqual(p[1].cause, 'disease');
  at(29.9); assert.ok(p[0].alive); at(30); assert.ok(!p[0].alive);
  assert.strictEqual(g.infected().length, 1, 'a new case starts when nobody is infected');
});
test('a level 1 phone gets exactly what a healthy phone gets', () => {
  const { g, p, s } = setup();
  const a = g.viewFor(s[0], 5); const b = g.viewFor(s[1], 5);
  for (const k of ['id', 'name']) { delete a.me[k]; delete b.me[k]; }
  delete a.isHost; delete b.isHost;
  assert.deepStrictEqual(a, b);
  g.levelUp(p[0], 6 * MIN);
  assert.strictEqual(g.viewFor(s[0]).me.level, 2);
  const others = JSON.stringify(g.viewFor(s[1]));
  assert.ok(!/"level":/.test(others.replace('"level":null', '')) && !others.includes('first strain'), 'nobody else can see levels');
  assert.ok(!JSON.stringify(g.viewFor(s[0])).includes('"first"'), 'the first strain is never revealed');
});
test('trial scoring: halved for a wrong declaration, halved for a missed level, quartered for both', () => {
  let x = setup(); x.set(2, 4); run(x.g, x.p, [1, 0, 2], [0, 0, 2], { required: 3 });
  assert.strictEqual(x.g.cure, 2.5); assert.ok(x.g.lastTrial.wrong && !x.g.lastTrial.missed);
  x = setup(); x.set(2, 4); run(x.g, x.p, [1, 3, 2], [0, 0, 4], { required: 3 }); assert.strictEqual(x.g.cure, 4);
  x = setup(); x.set(2, 2); run(x.g, x.p, [1, 3, 2], [0, 0, 2], { required: 3 }); assert.strictEqual(x.g.cure, 1);
  x = setup(); x.set(2, 2); run(x.g, x.p, [1, 3, 2], [0, 0, 0], { required: 3 }); assert.strictEqual(x.g.cure, 0.5);
});
test('a failed trial task earns nothing but still spreads the disease', () => {
  const x = setup(); x.set(2, 4); x.g.rand = () => 0.5;
  run(x.g, x.p, [1, 3, 2], [0, 0, 4], { fail: true });
  assert.strictEqual(x.g.cure, 0); assert.deepStrictEqual([x.p[1].level, x.p[3].level], [1, 1]);
});
test('each infected player rolls separately', () => {
  const x = setup(); x.set(2, 4); x.set(3, 3); const rolls = [0.99, 0.1]; let used = 0;
  x.g.rand = () => rolls[used++];
  run(x.g, x.p, [1, 2, 3], [0, 4, 3]);
  assert.strictEqual(used, 2); assert.strictEqual(x.p[1].level, 1);
});
test('filling the cure bar wins before anyone is infected', () => {
  const x = setup(); x.set(2, 4); x.g.cure = 14; x.g.rand = () => 0;
  run(x.g, x.p, [1, 3, 2], [0, 0, 4]);
  assert.strictEqual(x.g.result.winner, 'cure'); assert.strictEqual(x.p[1].level, 0);
});
test('no healthy players left loses', () => {
  const x = setup(); for (const i of [2, 3, 4, 5]) x.set(i, 3); x.g.rand = () => 0;
  run(x.g, x.p, [1, 3, 2], [0, 3, 3]);
  assert.strictEqual(x.g.result.winner, 'disease');
});
test('trials cost 3 supplies, are skipped without them, and are cancelled if someone is missing', () => {
  const { g, p } = setup();
  const t = trial(g, [0, 1, 2].map((i) => p[i].id)); assert.strictEqual(g.supplies, 0);
  g.openSite(p[0], t.site, 1); g.openSite(p[1], t.site, 1);
  assert.throws(() => g.openSite(p[0], (t.site % 10) + 1, 2), /Stay with your trial/);
  g.tick(61000);
  assert.strictEqual(g.trial, null); assert.ok(g.lastTrial.cancelled.includes('P2')); assert.strictEqual(g.cure, 0);
  assert.ok(g.nextTrialAt >= 91000, 'leaves a gap for votes');
  g.tick(g.nextTrialAt); assert.strictEqual(g.trial, null); assert.ok(g.events.some((e) => e.kind === 'skipped'));
});
test('levels are frozen from declaring until the results', () => {
  const { g, p } = setup(); g.nextTrialAt = 1e12; p[0].nextLevelAt = 5000;
  const t = trial(g, [0, 1, 2].map((i) => p[i].id)); for (const i of [0, 1, 2]) g.openSite(p[i], t.site, 1000);
  g.tick(20000); assert.strictEqual(p[0].level, 1);
  for (const i of [0, 1, 2]) g.declare(p[i], 0, 21000);
  g.finishTrial(true, 31000); assert.strictEqual(p[0].nextLevelAt, 35000);
});
test('contamination: level 3+ taints for 60 seconds, at the full spread chance', () => {
  const { g, p, set } = setup(); g.nextTrialAt = 1e12;
  const go = (i, site, now) => { p[i].lastSite = null; g.openSite(p[i], site, now); g.startSolo(p[i], now); g.finishSolo(p[i], true, now); };
  set(0, 2); go(0, 4, 0); assert.strictEqual(g.taints.size, 0);
  set(0, 3); go(0, 4, 0); assert.strictEqual(g.taints.get(4).chance, 0.25);
  g.rand = () => 0.24; go(1, 4, 59000); assert.strictEqual(p[1].level, 1);
  go(2, 4, 61000); assert.strictEqual(p[2].level, 0);
  g.rand = () => 0.26; go(0, 5, 0); go(3, 5, 10); assert.strictEqual(p[3].level, 0);
});
test('five solo tasks make a supply by default, and the host can change it; the same site twice in a row is refused', () => {
  assert.strictEqual(new Game('1', 0).settings.tasksPerSupply, 5);
  for (const n of [5, 2]) {
    const x = setup(6, { tasksPerSupply: n });
    for (let i = 1; i <= n; i++) { assert.strictEqual(x.g.supplies, 3); x.g.openSite(x.p[1], i, 0); x.g.startSolo(x.p[1], 0); x.g.finishSolo(x.p[1], true, 0); }
    assert.strictEqual(x.g.supplies, 4);
  }
  const { g, p } = setup(6, { tasksPerSupply: 3 });
  for (let i = 1; i <= 3; i++) { g.openSite(p[1], i, 0); g.startSolo(p[1], 0); g.finishSolo(p[1], true, 0); }
  assert.strictEqual(g.supplies, 4); assert.throws(() => g.openSite(p[1], 3, 0), /just here/);
});
test('kits detect level 1; testing yourself tells you', () => {
  const { g, p, s } = setup(); p[1].kits = 2; p[0].kits = 1;
  assert.match(g.useKit(p[1], p[0].id, 0), /P0 is infected/); assert.match(g.useKit(p[1], p[2].id, 0), /not infected/);
  assert.ok(!g.viewFor(s[0]).inbox.length, 'the target is not told');
  g.useKit(p[0], p[0].id, 0); assert.strictEqual(g.viewFor(s[0]).me.level, 1);
});
test('suppressant: 2 supplies, one level, once, never healthy', () => {
  const { g, p, set } = setup(); assert.throws(() => g.suppress(p[0], 0), /from level 2/); set(0, 4);
  g.suppress(p[0], 1000); assert.deepStrictEqual([p[0].level, g.supplies, p[0].nextLevelAt], [3, 1, 1000 + 6 * MIN]);
  g.supplies = 9; assert.throws(() => g.suppress(p[0], 0), /already used/);
  assert.ok(!g.events.filter((e) => e.pub).some((e) => e.kind === 'supplies' && e.text.includes('P0')), 'nobody hears who');
});
test('deadly outbreak only from dying of the disease', () => {
  let x = setup(); x.set(1, 1); x.g.rand = () => 0.49; x.g.dieOfDisease(x.p[0], 0); assert.strictEqual(x.g.healthy().length, 0);
  x = setup(); x.set(1, 1); x.g.rand = () => 0; vote(x, 2, 0, [2, 3, 4, 5]); assert.strictEqual(x.p[0].cause, 'vote'); assert.strictEqual(x.g.healthy().length, 4);
});
function vote({ g, p }, caller, target, yes) {
  g.callVote(p[caller], p[target].id, 1000);
  for (const m of ['here', 'ready']) for (const q of g.living()) g.voteAction(q, { move: m }, 5000);
  for (const [i, q] of p.entries()) if (q.alive) g.voteAction(q, { move: 'cast', yes: yes.includes(i) }, 11000);
}
test('votes: more than half of the living, a tie spares, one call each, clocks pause', () => {
  const x = setup(); const before = x.p[0].nextLevelAt; const next = x.g.nextTrialAt;
  vote(x, 1, 0, [1, 2, 3]); assert.ok(x.p[0].alive); assert.strictEqual(x.g.lastVote.level, null);
  assert.strictEqual(x.p[0].nextLevelAt, before + 10000); assert.strictEqual(x.g.nextTrialAt, next + 10000);
  assert.throws(() => x.g.callVote(x.p[1], x.p[0].id, 0), /already called/);
  vote(x, 2, 0, [1, 2, 3, 4]); assert.ok(!x.p[0].alive); assert.strictEqual(x.g.lastVote.level, 1);
});
test('no votes during a trial, no tasks during a vote', () => {
  const { g, p } = setup(); trial(g, [0, 1, 2].map((i) => p[i].id));
  assert.throws(() => g.callVote(p[1], p[0].id, 0), /trial is over/); g.cancelTrial(0, 'x');
  g.callVote(p[1], p[0].id, 0); assert.throws(() => g.openSite(p[2], 1, 0), /paused/);
});
test('spectators see everything and can do nothing', () => {
  const { g, p, s } = setup(); g.die(p[3], 0, 'left'); const v = g.viewFor(s[3]);
  assert.ok(v.spectator && v.players[0].level === 1 && v.events.length);
  for (const f of [() => g.openSite(p[3], 1, 0), () => g.callVote(p[3], p[0].id, 0), () => g.useKit(p[3], p[0].id, 0), () => g.declare(p[3], 0, 0)]) assert.throws(f, /You are dead/);
});
test('group tasks can be won and lost, with 2 or 3 people', () => {
  for (const n of [2, 3]) {
    const mk = (type) => { const x = setup(); const ids = x.p.slice(0, n).map((q) => q.id); const t = trial(x.g, ids, { type }); for (const i of ids) x.g.openSite(x.g.get(i), t.site, 0); for (const i of ids) x.g.declare(x.g.get(i), 0, 0); return { ...x, t, m: ids.map((i) => x.g.get(i)) }; };
    const done = (x, ok) => { assert.strictEqual(x.g.trial, null); assert.strictEqual(x.g.lastTrial.ok, ok); };
    for (const ok of [true, false]) { const x = mk('describe'); assert.strictEqual(new Set(x.t.g.options.map((o) => JSON.stringify(o))).size, 8); x.g.groupAction(x.g.get(x.t.g.picker), { pick: ok ? x.t.g.answer : (x.t.g.answer + 1) % 8 }, 1); done(x, ok); }
    let x = mk('sync'); x.m.forEach((q, i) => x.g.groupAction(q, {}, 100 + i * 300)); done(x, true);
    x = mk('sync'); for (let k = 0; k < 3; k++) x.m.forEach((q, i) => x.g.groupAction(q, {}, 5000 * k + i * 1200)); done(x, false);
    x = mk('sequence'); while (x.g.trial) { const all = Object.entries(x.t.g.vials).filter(([, v]) => v.length).sort((a, b) => a[1][0] - b[1][0]); x.g.groupAction(x.g.get(all[0][0]), {}, 1); } done(x, true);
    x = mk('steady'); for (const q of x.m) x.g.groupAction(q, { move: 'down' }, 0); let c = x.t.g.cueAt; for (const q of x.m) x.g.groupAction(q, { move: 'up' }, c + 500); done(x, true);
    x = mk('steady'); for (let k = 0; k < 2; k++) { for (const q of x.m) x.g.groupAction(q, { move: 'down' }, 0); x.g.groupAction(x.m[0], { move: 'up' }, 1); } done(x, false);
  }
});
test('solo puzzles can all be solved', () => {
  for (let i = 0; i < 200; i++) {
    let z = makeSolo('pipette'); assert.ok(checkSolo('pipette', z, z.rounds.map((r) => r.start + r.width / 2)) && z.rounds.every((r) => r.start + r.width <= 100));
    z = makeSolo('culture'); assert.ok(checkSolo('culture', z, z.rounds.map((r) => r.answer)));
    z = makeSolo('microscope'); assert.ok(checkSolo('microscope', z, z.rounds.map((r) => r.odd)));
    z = makeSolo('vials'); assert.ok(checkSolo('vials', z, z.vials.slice().sort((a, b) => a - b)) && !checkSolo('vials', z, null));
  }
});
test('settings are checked and only the host can change them', () => {
  const g = new Game('1', 0); const h = g.addPlayer('H', { host: true }); const o = g.addPlayer('O');
  g.handle(h.secret, { type: 'settings', values: { outbreak: 900, trialCost: '4' } }, 0); assert.deepStrictEqual([g.settings.outbreak, g.settings.trialCost], [100, 4]);
  assert.throws(() => g.handle(h.secret, { type: 'settings', values: { nope: 1 } }, 0)); assert.throws(() => g.handle(o.secret, { type: 'settings', values: {} }, 0), /Only the host/);
  assert.strictEqual(new Set(SITE_CODES).size, 30);
});
test('60 whole bot games finish', () => { for (let i = 0; i < 60; i++) assert.ok(!play(4 + i % 6, [9, 5, 4][i % 3]).stuck); });
if (bad) process.exitCode = 1;
