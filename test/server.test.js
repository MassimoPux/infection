'use strict';
// End-to-end check: starts the real server and plays the start of a game over HTTP.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { SITE_CODES } = require('../game');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;

async function post(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

// Reads the first state message from the event stream.
async function view(game, secret) {
  const r = await fetch(`${BASE}/api/stream?game=${game}&secret=${secret}`);
  const reader = r.body.getReader();
  let buf = '';
  while (!buf.includes('data: {"game"')) buf += new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  return JSON.parse(buf.slice(buf.indexOf('data: {"game"') + 6).split('\n')[0]);
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT } });
  srv.stderr.pipe(process.stderr);
  await new Promise((r) => srv.stdout.once('data', r));
  try {
    const page = await fetch(BASE + '/');
    assert.strictEqual(page.headers.get('x-infection'), '1');
    assert.ok(!(await page.text()).includes('__VERSION__'));
    assert.strictEqual((await (await fetch(BASE + '/healthz')).json()).app, 'infection');
    const host = await post('/api/create', { name: 'Host' });
    const g = host.game;
    const all = [host];
    for (const n of ['Ana', 'Ben', 'Cy', 'Dee', 'Eli']) all.push(await post('/api/join', { game: g, name: n }));
    const act = (p, type, x = {}) => post('/api/action', { game: g, secret: p.secret, type, ...x });
    await assert.rejects(post('/api/join', { game: g, name: 'ana' }), /taken/);
    await assert.rejects(act(all[1], 'start'), /Only the host/);
    const cards = await post('/api/cards', { game: g, secret: host.secret });
    assert.strictEqual(cards.sites.length, 10); assert.strictEqual(cards.prefix, 'FC:');
    await act(host, 'siteName', { site: 1, name: 'Kitchen' });
    await act(host, 'settings', { values: { outbreak: 60 } });
    await act(host, 'start');
    const v = await view(g, all[1].secret);
    assert.strictEqual(v.phase, 'running'); assert.strictEqual(v.siteNames[0], 'Kitchen'); assert.strictEqual(v.settings.outbreak, 60);
    assert.ok(v.players.every((p) => p.level === undefined) && v.me.level === null && !v.events);
    assert.deepStrictEqual((await act(all[1], 'scan', { code: 'FC:' + SITE_CODES[0] })).reply, { solo: true });
    assert.ok((await act(all[1], 'startSolo')).reply.puzzle);
    assert.strictEqual((await act(all[1], 'submitSolo', { answer: 'nonsense' })).reply.ok, false);
    await assert.rejects(act(all[1], 'scan', { code: 'nope' }), /not one of the site codes/);
    await assert.rejects(act(all[1], 'debugCmd', { cmd: 'cure' }), /Only the host/);
    await assert.rejects(act(host, 'debugCmd', { cmd: 'cure' }), /Debug mode only/);
    await act(host, 'callVote', { target: v.me.id });
    assert.strictEqual((await view(g, all[2].secret)).vote.stage, 'gather');
    console.log('ok   server end-to-end');
  } catch (e) {
    console.error('FAIL server end-to-end');
    console.error(e);
    process.exitCode = 1;
  } finally {
    srv.kill();
  }
})();
