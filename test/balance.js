'use strict';
// Plays whole games with bots on the real engine: node test/balance.js [games]
const { Game } = require('../game');
const N = Number(process.argv[2]) || 200;
function play(n, voteAt, settings = {}) {
  const g = new Game('0000', 0);
  g.debug = true; g.botVoteAt = voteAt; g.setSettings(settings);
  for (let i = 0; i < n; i++) g.addPlayer('B' + i, { bot: true });
  let now = 1000;
  g.start(now);
  const first = [...g.players.values()].filter((p) => p.first);
  while (g.phase === 'running' && now < 3 * 3600e3) { now += 500; g.tick(now); }
  const won = g.phase === 'over' && g.result.winner === 'cure';
  const all = [...g.players.values()];
  return { won, stuck: g.phase !== 'over', first: won ? first.filter((p) => p.alive).length / first.length : 0,
    alive: all.filter((p) => p.alive).length, min: (now - 1000) / 60000, supplies: g.supplies,
    voted: all.filter((p) => p.cause === 'vote').length, disease: all.filter((p) => p.cause === 'disease').length };
}
if (require.main === module) {
  for (const n of [6, 7, 8, 9]) for (const v of [9, 5, 4, 3]) {
    const r = Array.from({ length: N }, () => play(n, v));
    const avg = (k) => r.reduce((s, x) => s + Number(x[k]), 0) / N;
    console.log(`${n} players, vote at ${v === 9 ? 'never' : v}: team ${(avg('won') * 100).toFixed(0)}% first ${(avg('first') * 100).toFixed(0)}% | ${avg('min').toFixed(0)} min | alive ${avg('alive').toFixed(1)} voted ${avg('voted').toFixed(1)} disease ${avg('disease').toFixed(1)} | spare supplies ${avg('supplies').toFixed(0)} | stuck ${avg('stuck')}`);
  }
}
module.exports = { play };
