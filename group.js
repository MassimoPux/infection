'use strict';
// Infection — the four group tasks used in cure trials. All work with 2 or 3 players.
//
// init(game, trial, now)        -> task state (trial.g)
// act(game, trial, player, data, now) -> true/false when the task is over, else undefined
// tick(game, trial, now)        -> true/false when over, 'changed' to refresh phones, else undefined
// view(game, trial, player)     -> what this player's phone shows
// bot(game, trial, player, now) -> a move for a bot, or null
const { randomInt } = require('crypto');
const rint = (n) => randomInt(n);
const pick = (a) => a[rint(a.length)];
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rint(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const SHAPES = ['round', 'oval', 'bean', 'triangle'];
const EDGES = ['smooth', 'spiky', 'dashed'];
const OUTSIDE = ['shape', 'edge'];
const INSIDE = ['nuclei', 'tails'];
const newCell = () => ({ shape: pick(SHAPES), edge: pick(EDGES), nuclei: 1 + rint(4), tails: rint(4) });
const cellKey = (c) => `${c.shape}|${c.edge}|${c.nuclei}|${c.tails}`;
const only = (c, keys) => Object.fromEntries(keys.map((k) => [k, c[k]]));
const say = (c) => [
  c.shape && `it's ${c.shape} with a ${c.edge} edge`,
  c.nuclei !== undefined && `it has ${c.nuclei} ${c.nuclei === 1 ? 'nucleus' : 'nuclei'} and ${c.tails || 'no'} tail${c.tails === 1 ? '' : 's'}`,
].filter(Boolean).join(', and ');

const SYNC_MS = 1000;      // all presses must land inside this
const SYNC_GIVE_UP = 3000; // a press with no company counts as a miss after this
const STEADY_MS = 1800;    // let go within this after the cue

module.exports = {
  // Two players each see half of a cell and describe it; the third picks it out.
  describe: {
    name: 'Describe the sample',
    init(game, t) {
      const [picker, ...others] = shuffle(t.members.slice());
      const cell = newCell();
      const seen = new Set([cellKey(cell)]);
      const options = [cell];
      // Lookalikes share one half with the real one, so both descriptions matter.
      while (options.length < 8) {
        const o = { ...newCell(), ...only(cell, pick([OUTSIDE, INSIDE, [pick(OUTSIDE), pick(INSIDE)]])) };
        if (!seen.has(cellKey(o))) { seen.add(cellKey(o)); options.push(o); }
      }
      shuffle(options);
      const parts = others.length === 1 ? { [others[0]]: [...OUTSIDE, ...INSIDE] } : { [others[0]]: OUTSIDE, [others[1]]: INSIDE };
      return { picker, parts, cell, options, answer: options.indexOf(cell) };
    },
    act(game, t, p, d) { return p.id === t.g.picker ? Number(d.pick) === t.g.answer : undefined; },
    tick() {},
    view(game, t, p) {
      const g = t.g;
      if (p.id !== g.picker) return { part: only(g.cell, g.parts[p.id]), picker: game.nm(g.picker) };
      const bots = Object.keys(g.parts).filter((id) => game.isBot(id));
      return { options: g.options, describers: Object.keys(g.parts).map((id) => game.nm(id)), botSays: bots.map((id) => `${game.nm(id)}: "${say(only(g.cell, g.parts[id]))}."`) };
    },
    bot(game, t, p, now) {
      if (p.id !== t.g.picker || !game.after(t.bots, 'pick', now, 15000)) return null;
      return { pick: rint(100) < 88 ? t.g.answer : (t.g.answer + 1) % 8 };
    },
  },

  // Everyone presses at the same moment. Three tries.
  sync: {
    name: 'Synchronised injection',
    init() { return { tries: 3, press: {}, last: null }; },
    act(game, t, p, d, now) {
      const g = t.g;
      if (g.press[p.id]) return undefined;
      g.press[p.id] = now;
      const times = Object.values(g.press);
      if (times.length < t.members.length) return undefined;
      const gap = Math.max(...times) - Math.min(...times);
      if (gap <= SYNC_MS) return true;
      return this.miss(g, `${(gap / 1000).toFixed(1)} seconds apart`);
    },
    miss(g, why) { g.press = {}; g.last = why; return --g.tries <= 0 ? false : undefined; },
    tick(game, t, now) {
      const times = Object.values(t.g.press);
      if (!times.length || now - Math.min(...times) < SYNC_GIVE_UP) return undefined;
      const r = this.miss(t.g, 'someone didn\'t press');
      return r === undefined ? 'changed' : r;
    },
    view(game, t, p) { return { tries: t.g.tries, last: t.g.last, pressed: !!t.g.press[p.id], count: Object.keys(t.g.press).length, total: t.members.length }; },
    bot(game, t, p, now) {
      const g = t.g;
      if (g.press[p.id]) return null;
      const people = t.members.filter((id) => !game.isBot(id));
      // Bots follow a person's press; with no people, they just go.
      if (people.length ? people.some((id) => g.press[id]) : Object.keys(g.press).length || game.after(t.bots, 'go' + g.tries, now, 8000)) return {};
      return null;
    },
  },

  // Everyone holds secret numbered vials, and plays them lowest to highest without talking.
  sequence: {
    name: 'Silent sequence',
    init(game, t) {
      const nums = new Set();
      while (nums.size < t.members.length * 2) nums.add(1 + rint(100));
      const deck = [...nums];
      return { vials: Object.fromEntries(t.members.map((id, i) => [id, [deck[i * 2], deck[i * 2 + 1]].sort((a, b) => a - b)])), played: [], lives: 2, last: null, turn: 0 };
    },
    act(game, t, p) {
      const g = t.g;
      if (!g.vials[p.id].length) return undefined;
      const n = g.vials[p.id].shift();
      g.played.push(n); g.turn++;
      let skipped = 0;
      for (const id of t.members) { const keep = g.vials[id].filter((x) => x > n); skipped += g.vials[id].length - keep.length; g.vials[id] = keep; }
      g.last = skipped ? `${n} was too soon: ${skipped} lower ${skipped === 1 ? 'vial was' : 'vials were'} still held.` : null;
      if (skipped && --g.lives <= 0) return false;
      return Object.values(g.vials).every((v) => !v.length) ? true : undefined;
    },
    tick() {},
    view(game, t, p) { return { mine: t.g.vials[p.id], played: t.g.played, lives: t.g.lives, last: t.g.last, left: t.members.map((id) => ({ name: game.nm(id), n: t.g.vials[id].length })) }; },
    bot(game, t, p, now) {
      const lowest = Math.min(...Object.values(t.g.vials).flat());
      const mine = t.g.vials[p.id][0];
      return mine === lowest && game.after(t.bots, `v${p.id}${t.g.turn}`, now, 3500) ? {} : null;
    },
  },

  // Everyone holds a button, then lets go when the signal changes. Two tries.
  steady: {
    name: 'Steady hands',
    init() { return { tries: 2, down: new Set(), cueAt: 0, off: new Set(), last: null, round: 1 }; },
    reset(g, why) { g.down.clear(); g.off.clear(); g.cueAt = 0; g.last = why; g.round++; return --g.tries <= 0 ? false : undefined; },
    act(game, t, p, d, now) {
      const g = t.g;
      if (d.round && d.round !== g.round) return undefined; // a late tap from the last try
      if (d.move === 'down') {
        if (g.cueAt) return undefined;
        g.down.add(p.id);
        if (g.down.size === t.members.length) g.cueAt = now + 3000 + rint(4000);
        return undefined;
      }
      if (!g.cueAt) { g.down.delete(p.id); return undefined; }
      if (g.off.has(p.id)) return undefined;
      if (now < g.cueAt) return this.reset(g, `${p.name} let go too early.`);
      g.off.add(p.id);
      return g.off.size === t.members.length ? true : undefined;
    },
    tick(game, t, now) {
      const g = t.g;
      if (!g.cueAt || now <= g.cueAt + STEADY_MS) return undefined;
      const slow = t.members.filter((id) => !g.off.has(id)).map((id) => game.nm(id)).join(' and ');
      const r = this.reset(g, `${slow} let go too late.`);
      return r === undefined ? 'changed' : r;
    },
    view(game, t, p) { const g = t.g; return { tries: g.tries, last: g.last, round: g.round, down: g.down.size, iAmDown: g.down.has(p.id), total: t.members.length, cueAt: g.cueAt, off: g.off.has(p.id) }; },
    bot(game, t, p, now) {
      const g = t.g;
      if (!g.down.has(p.id)) return !g.cueAt && game.after(t.bots, `h${p.id}${g.round}`, now, 2500) ? { move: 'down' } : null;
      return g.cueAt && !g.off.has(p.id) && now >= g.cueAt + 300 + rint(300) ? { move: 'up' } : null;
    },
  },
};
