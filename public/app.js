'use strict';
// Infection — phone client.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The specimen: healthy pink tissue with a dark growth covering `bad` (0 to 1) of it.
// The first cells to turn are the last to be cured, and one of them is watching.
function specimen(name, bad, eyes = 1) {
  const s = SLIDES[name]; const n = Math.round(s.cells.length * bad);
  const key = `${name}|${n}|${eyes}`;
  if (specimen.cache[key]) return specimen.cache[key];
  const HEALTHY = ['#ffc2d8', '#ffd0e1', '#fbb3cf']; const BAD = ['#3a0f63', '#54157c', '#2a0a4d'];
  // Only cells well inside the picture can have eyes, so they are never cropped away.
  const inside = s.cells.filter(([x, y, order]) => order < n && x > s.w * 0.14 && x < s.w * 0.86 && y > 28 && y < s.h - 28).map((c) => c[2]).sort((p, q) => p - q);
  const watching = new Set(name === 'rim' ? [0.2, 0.55, 0.9].map((f) => inside[Math.floor(inside.length * f)]) : inside.filter((o) => o % 23 === 0 && o / 23 < eyes));
  let a = ''; let b = ''; let top = '';
  s.cells.forEach(([x, y, order, r, tilt, ok, sick], i) => {
    if (order >= n) { a += `<polygon points="${ok}" fill="${HEALTHY[i % 3]}" stroke="${HEALTHY[i % 3]}"/><circle cx="${x}" cy="${y}" r="${r - 1}" fill="#b05fb8"/>`; return; }
    const c = BAD[i % 3];
    b += `<polygon points="${sick}" fill="${c}" stroke="${c}"/>`;
    if (watching.has(order)) top += `<g class="eyes"><ellipse cx="${x - 7}" cy="${y}" rx="6" ry="8" fill="#fff"/><ellipse cx="${x + 7}" cy="${y}" rx="6" ry="8" fill="#fff"/><circle cx="${x - 6}" cy="${y + 2}" r="3" fill="#1b0633"/><circle cx="${x + 8}" cy="${y + 2}" r="3" fill="#1b0633"/></g>`;
    else b += `<ellipse cx="${x}" cy="${y}" rx="${r + 3}" ry="${r + 1}" transform="rotate(${tilt} ${x} ${y})" fill="#ff3f86"/>`;
  });
  return (specimen.cache[key] = `<svg viewBox="0 0 ${s.w} ${s.h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g stroke-width="6" stroke-linejoin="round">${a}${b}</g>${top}</svg>`);
}
specimen.cache = {};
const slab = (label, bad, cls = '', eyes = 1) => `<header class="label">${label}</header><div class="slide ${cls}">${specimen('band', bad, eyes)}</div>`;
// How much of the slide is still diseased. It shows the cure and nothing else: never how many players are infected.
const uncured = (st) => 0.6 * Math.max(0, 1 - st.cure / st.cureTarget);

const S = { sess: null, hostSess: null, st: null, es: null, offset: 0, solo: false, play: null, sheet: null, showMe: false, seenFeed: 0, seenInbox: 0, shownTrial: 0, trialResult: null, ui: null, sel: null };

const now = () => Date.now() + S.offset;
const mmss = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const cd = (until) => `<span class="mono" data-cd="${until}">${mmss(until - now())}</span>`;
const siteName = (n) => (S.st && S.st.siteNames[n - 1]) || `Site ${n}`;
const nameOf = (id) => (S.st.players.find((p) => p.id === id) || {}).name || '?';
const names = (ids) => ids.map((id) => esc(nameOf(id))).join(', ');
const lvl = (l) => (l ? `level ${l}` : 'healthy');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('infection-' + k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem('infection-' + k) : localStorage.setItem('infection-' + k, JSON.stringify(v)); } catch {} },
};
function saveSess(s) { S.sess = s; store.set('sess', s); }
function saveHostSess(s) { S.hostSess = s; store.set('host', s); }

const APP_VERSION = $('meta[name="app-version"]').content;
function reloadIfOutdated(v) {
  if (!v || v === APP_VERSION) return false;
  try { if (sessionStorage.getItem('infection-reloaded') === v) return false; sessionStorage.setItem('infection-reloaded', v); } catch { return false; }
  location.reload();
  return true;
}

// ---------- network ----------

async function post(path, body) {
  let r;
  try { r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error('No connection to the game server.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}
async function act(type, extra = {}) {
  try {
    const j = await post('/api/action', { ...extra, game: S.sess.game, secret: S.sess.secret, type });
    if (j.message) toast(j.message, 'good');
    return j;
  } catch (e) { toast(e.message, 'error'); return null; }
}

function connect() {
  if (S.es) S.es.close();
  S.es = null; S.st = null;
  if (!S.sess) return render();
  const es = new EventSource(`/api/stream?game=${encodeURIComponent(S.sess.game)}&secret=${encodeURIComponent(S.sess.secret)}`);
  S.es = es;
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.onmessage = (e) => { const st = JSON.parse(e.data); if (!reloadIfOutdated(st.version)) receive(st); };
  es.addEventListener('gone', () => { es.close(); S.es = null; S.st = null; saveSess(null); closeAll(); toast('That game is no longer on the server.', 'error'); render(); });
  render();
}

function receive(st) {
  const prev = S.st;
  S.offset = st.now - Date.now();
  S.st = st;
  setConn(true);
  news(st, !prev);
  if (prev && prev.phase !== st.phase) {
    closeAll(); S.trialResult = null; S.showMe = false; S.toTop = true;
    if (st.phase === 'over') Sound.play(st.result.winner === 'cure' ? 'win' : 'lose');
  }
  if (prev && prev.me.alive && !st.me.alive) { closeAll(); S.toTop = true; buzz([400, 100, 400]); }
  // Results stay up for the people who were in the trial until they close them.
  const lt = st.lastTrial;
  if (!prev) S.shownTrial = lt ? lt.id : 0;
  else if (lt && lt.id !== S.shownTrial) {
    S.shownTrial = lt.id;
    if (st.phase === 'running' && st.me.alive && lt.members.includes(st.me.id) && !lt.cancelled) S.trialResult = lt;
  }
  if (S.solo && ((prev && prev.me.solo && !st.me.solo) || st.vote) && !(S.play && S.play.result)) { if (S.play && !S.play.sent && st.vote) toast('Your task stopped for the vote.'); if (!S.play || !S.play.sent) closeSolo(); }
  Sound.setActive(st.phase !== 'lobby');
  render();
  if (S.toTop) { S.toTop = false; scrollTo(0, 0); }
  renderOverlay();
  if (S.sheet) renderSheet();
}

function setConn(ok) {
  $('#conn').className = 'conn ' + (ok ? 'ok' : 'bad');
  clearTimeout(S.connTimer);
  if (ok) { $('#reconnect')?.remove(); return; }
  S.connTimer = setTimeout(() => { if (!$('#reconnect') && S.sess) document.body.insertAdjacentHTML('beforeend', '<div id="reconnect" class="reconnect">Reconnecting to the game…</div>'); }, 3000);
}

const NEWS = { death: ['death', 'death'], trial: ['info', 'trial'], trialdone: ['good', 'trialDone'], trialfail: ['error', 'trialFail'], cancelled: ['error', 'trialFail'], skipped: ['error', 'fail'], vote: ['info', 'vote'], spared: ['good', 'success'], supplies: ['info', null], start: [null, 'start'] };
function news(st, first) {
  const top = (l) => (l || []).reduce((m, e) => Math.max(m, e.id), 0);
  const f = top(st.feed); const i = top(st.inbox);
  if (first || st.phase === 'lobby') { S.seenFeed = f; S.seenInbox = i; return; }
  for (const e of st.feed || []) {
    if (e.id <= S.seenFeed || !NEWS[e.kind]) continue;
    const [kind, sound] = NEWS[e.kind];
    if (kind) toast(e.text, kind);
    if (sound) Sound.play(sound);
    if (e.kind === 'trial' && st.trial && st.trial.mine) buzz([200, 80, 200]);
    if (e.kind === 'vote' || e.kind === 'death') buzz([300, 80, 300]);
  }
  // Private news never shows its text or makes a sound: people nearby could see or hear it.
  if (i > S.seenInbox) { if (!S.showMe) toast('You have a private message. Check your health.'); buzz([60]); }
  S.seenFeed = Math.max(S.seenFeed, f); S.seenInbox = Math.max(S.seenInbox, i);
}
function buzz(p) { try { navigator.vibrate?.(p); } catch {} }
function toast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.setAttribute('role', 'status'); el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'death' ? 7000 : 4500);
}
function closeAll() { closeSolo(); closeSheet(); closeScanner(); $('#task').hidden = true; $('#task').innerHTML = ''; S.ui = null; }

// ---------- main screens ----------

// Redrawing while someone types closes the keyboard on iPhone, so wait until they finish.
const typing = () => { const el = document.activeElement; return !!el && el.tagName === 'INPUT' && el.type !== 'checkbox' && $('#app').contains(el); };
document.addEventListener('focusout', () => setTimeout(() => { if (S.pending && !typing()) render(); }, 0));

function render() {
  if (typing() && S.st && S.st.phase === 'lobby') { S.pending = true; return; }
  S.pending = false;
  const st = S.st;
  const open = $$('#app details[open]').map((d) => d.id);
  let html;
  if (!S.sess) html = viewStart();
  else if (!st) html = slab('<h1>Infection</h1><p>Waking up the server…</p>', 0.36);
  else if (st.phase === 'lobby') html = viewLobby(st);
  else if (st.phase === 'over') html = viewOver(st);
  else if (st.spectator) html = viewSpectator(st);
  else if (!st.me.briefed) html = viewBriefing(st);
  else html = viewHome(st);
  if (S.hostSess && S.sess) html = `<div class="card alert row"><span><b>Debug:</b> playing as ${esc(st ? st.me.name : 'a bot')}</span><button class="small fit" data-act="backHost">Back to me</button></div>` + html;
  $('#app').innerHTML = html;
  for (const id of open) { const d = document.getElementById(id); if (d) d.open = true; }
  if (st && st.phase === 'lobby' && window.qrcode) { const q = qrcode(0, 'M'); q.addData(`${location.origin}/join/${st.game}`); q.make(); $('#invite').innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); }
}

function viewStart() {
  const m = location.pathname.match(/\/join\/(\d{4})/);
  return `${slab('<h1>Infection</h1><p>One team. One disease. Find the cure before it finds you.</p>', 0.36)}
  <div class="card"><label for="name">Your name</label><input id="name" maxlength="20" autocomplete="off" value="${esc(store.get('name') || '')}">
    <label for="code">Game code</label><input id="code" inputmode="numeric" maxlength="4" placeholder="4 digits" value="${m ? m[1] : ''}">
    <div style="height:14px"></div><button data-act="join">Join game</button><button class="ghost" data-act="create">Host a new game</button></div>`;
}

const SETTING_LABELS = {
  curePerPlayer: 'Cure points needed per player', trialEvery: 'Seconds between cure trials', trialCost: 'Supplies per trial', suppressCost: 'Supplies per suppressant', tasksPerSupply: 'Solo tasks per supply',
  levelMin: 'Minutes per level', firstMin: 'Minutes per level, first strain', taintSec: 'Contamination, seconds', outbreak: 'Deadly outbreak chance, %',
  spread1: 'Level 1 spread, %', spread2: 'Level 2 spread, %', spread3: 'Level 3 spread, %', spread4: 'Level 4 spread, %', spread5: 'Level 5 spread, %',
};
function viewLobby(st) {
  const host = st.isHost; const off = host ? '' : ' disabled';
  const field = (k) => `<div><label for="set-${k}">${SETTING_LABELS[k]}</label><input id="set-${k}" data-setting="${k}" type="number" inputmode="decimal" step="any" min="${st.limits[k][1]}" max="${st.limits[k][2]}" value="${st.settings[k]}"${off}></div>`;
  const changed = Object.keys(SETTING_LABELS).filter((k) => st.settings[k] !== st.limits[k][0]).length;
  return `${slab('<h1>Infection</h1>', 0.22, 'short')}
  <div class="card center"><div>Game code</div><div class="code">${esc(st.game)}</div><div class="invite-qr" id="invite"></div></div>
  <div class="card"><h3>Players (${st.players.length})</h3><ul class="list">${st.players.map((p) => `<li><span>${esc(p.name)}${p.host ? ' <span class="chip">host</span>' : ''}${p.bot ? ' <span class="chip">bot</span>' : ''}</span><span class="row fit">${host && st.debug ? `<label class="check" style="margin:0"><input type="checkbox" data-force="${p.id}"${p.forced ? ' checked' : ''}> first</label>` : ''}${host && !p.host ? `<button class="small ghost fit" data-act="kick" data-id="${p.id}">Remove</button>` : ''}</span></li>`).join('')}</ul>
    <p class="small muted">Best with 6 to 9 players. You need at least ${st.minPlayers}.</p></div>
  <div class="card"><h3 id="fi">Infected at the start</h3><div class="choices" role="group" aria-labelledby="fi">${[0, 1, 2, 3].map((n) => `<button class="${st.settings.firstInfected === n ? 'on' : ''}" aria-pressed="${st.settings.firstInfected === n}" data-act="firstInfected" data-n="${n}"${off}>${n || 'Auto'}</button>`).join('')}</div>
    <p class="small muted">${st.settings.firstInfected ? 'Nobody is told who.' : `Auto starts with ${st.players.length >= 8 ? 2 : 1} for ${st.players.length} ${st.players.length === 1 ? 'player' : 'players'}: 1, or 2 with 8 or more. Nobody is told who.`}</p></div>
  <div class="card"><h3>Sites</h3><label for="set-sites">How many sites</label><div class="stepper"><button data-act="sites" data-by="-1" aria-label="One fewer site"${off || (st.settings.sites <= st.limits.sites[1] ? ' disabled' : '')}>−</button><input id="set-sites" data-setting="sites" type="number" inputmode="numeric" min="${st.limits.sites[1]}" max="${st.limits.sites[2]}" value="${st.settings.sites}"${off}><button data-act="sites" data-by="1" aria-label="One more site"${off || (st.settings.sites >= st.limits.sites[2] ? ' disabled' : '')}>+</button></div>
    <p class="small muted">${host ? `Put out cards 1 to ${st.settings.sites}, then name each one after where it is. You can use up to ${st.limits.sites[2]}.` : 'Where each card is.'}</p>
    <div class="grid2">${st.siteNames.map((n, i) => `<div><label for="sn-${i}">Site ${i + 1}</label><input id="sn-${i}" data-site="${i + 1}" maxlength="24" value="${esc(n)}" placeholder="Site ${i + 1}"${off}></div>`).join('')}</div>
    <label for="meet">Where everyone meets for votes</label><select id="meet"${off}>${st.siteNames.map((_, i) => `<option value="${i + 1}"${st.meetingSite === i + 1 ? ' selected' : ''}>${esc(siteName(i + 1))}</option>`).join('')}</select></div>
  <details class="card" id="d-settings"><summary>Game settings${changed ? ` (${changed} changed)` : ''}</summary><div class="grid2" style="align-items:end">${Object.keys(SETTING_LABELS).map(field).join('')}</div>
    ${host ? '<div style="height:14px"></div><button class="ghost" data-act="resetSettings">Reset to standard rules</button>' : ''}</details>
  ${host ? `<div class="card"><label class="check"><input type="checkbox" data-toggle="debug"${st.debug ? ' checked' : ''}> Debug mode (bots, fake scans)</label>
    ${st.debug ? `<label class="check"><input type="checkbox" data-toggle="fast"${st.fast ? ' checked' : ''}> Fast timers (×4)</label><p class="small muted">Tick "first" next to a player to choose who starts infected.</p><button class="ghost" data-act="addBot">Add a bot</button>` : ''}
    <div style="height:8px"></div><button class="ghost" data-act="cards">Print QR cards</button><button class="big" data-act="start">Start the game</button></div>` : '<p class="center muted">Waiting for the host to start…</p>'}
  <button class="ghost" data-act="mute">${Sound.isMuted() ? 'Turn sound on' : 'Turn sound off'}</button><button class="ghost" data-act="leave">Leave game</button>`;
}

function viewBriefing(st) {
  const s = st.settings;
  return `${slab('<h1>The outbreak has begun</h1>', 0.1, 'short')}
  <div class="card"><p><b>Everyone is on the same team, even the infected.</b> Finish the cure and everyone still alive wins. If nobody healthy is left, everyone loses.</p>
    <p><b>You could be infected right now.</b> Your phone only tells you at level 2.</p>
    <p><b>Solo tasks</b> earn supplies. <b>Cure trials</b> spend them, and only infected players add cure points.</p>
    <p><b>Sicker players add more</b>, but spread it more. Level 3 and up also contaminates sites.</p>
    <p><b>If you die, you lose</b>, even if the cure is found. That includes being voted out.</p></div>
  <div class="card alert"><b>Say anything you like, true or false. Never show anyone your screen.</b></div>
  <button class="big" data-act="briefed">I understand</button>`;
}

function cureBar(st) {
  return `<div class="slide short" role="progressbar" aria-label="Cure" aria-valuenow="${st.cure}" aria-valuemax="${st.cureTarget}">${specimen('band', uncured(st))}</div>
    <p class="cured"><b>${Math.min(st.cure, st.cureTarget)} of ${st.cureTarget} cured</b></p>`;
}
function stats(st) {
  const n = st.settings.tasksPerSupply;
  return `<div class="stats"><div class="card dark"><b>${st.supplies}</b>Supplies ${n > 1 ? `<span class="pips" title="${st.taskProgress} of ${n} tasks towards the next">${Array.from({ length: n }, (_, i) => `<i class="${i < st.taskProgress ? 'on' : ''}"></i>`).join('')}</span>` : ''}</div>
    <div class="card dark"><b>${st.vote ? 'Paused' : st.trial ? 'Now' : cd(st.nextTrialAt)}</b>${st.vote ? 'Vote running' : st.trial ? 'Trial running' : 'Next trial'}</div></div>`;
}
const STAGE = { gather: 'Gathering', declare: 'Declaring levels', task: 'Doing the task' };
function trialCard(st) {
  const t = st.trial;
  if (!t) {
    const l = st.lastTrial;
    if (!l) return '';
    return `<div class="card dark"><h3>Last trial: ${esc(siteName(l.site))}</h3>${l.cancelled ? `<p>Cancelled: ${esc(l.cancelled)}.</p>` : `${resultLines(l)}`}</div>`;
  }
  const mine = t.mine && t.stage === 'gather';
  return `<div class="card ${mine ? 'alert' : ''}"><h3>${mine ? `Go to ${esc(siteName(t.site))} now` : `Cure trial at ${esc(siteName(t.site))}`}</h3>
    <p>${t.members.map((id, i) => `${esc(nameOf(id))}${t.stage === 'gather' && t.present.includes(id) ? ' (here)' : ''}${t.decl ? `: ${lvl(t.decl[i])}` : ''}`).join('<br>')}</p>
    <p>Needs <b>level ${t.required} or higher</b>. ${STAGE[t.stage]}: ${cd(t.deadline)}</p>
    ${mine ? (t.present.includes(st.me.id) ? '<p><b>You\'re checked in. Stay here.</b></p>' : '<button class="big" data-act="scan">Scan in</button>') : ''}</div>`;
}
function resultLines(l, points = true) {
  return `<p>${l.members.map((id, i) => `${esc(nameOf(id))} declared ${lvl(l.decl[i])}`).join('<br>')}</p>${points ? `<p><b>${l.ok ? `+${l.points} cure` : 'The task failed: no cure points'}</b></p>` : ''}
    <p>${l.wrong ? 'At least one declaration was <b>wrong</b>.' : 'Every declaration was right.'}${l.missed ? ` Nobody was level ${l.required} or higher.` : ''}</p>`;
}
const feedRows = (list) => `<ul class="feed">${list.slice().reverse().map((e) => `<li class="${e.kind === 'death' ? 'death' : ''}"><span class="t">${mmss(e.t)}</span>${esc(e.text)}</li>`).join('') || '<li>Nothing yet.</li>'}</ul>`;
const CAUSE = { vote: 'voted out', disease: 'died of the disease', left: 'left the game' };

function viewHome(st) {
  const me = st.me;
  return `<header class="label topbar"><div class="who">${esc(me.name)}</div><div class="row fit"><span class="mono" data-up="${st.startedAt}">${mmss(now() - st.startedAt)}</span><button class="small ghost" data-act="mute">${Sound.isMuted() ? 'Sound off' : 'Sound on'}</button></div></header>
  ${cureBar(st)}${trialCard(st)}${stats(st)}<div style="height:14px"></div>
  ${me.solo && !S.solo ? `<button class="big" data-act="openSolo">Return to ${esc(me.solo.name)}</button>` : st.trial && st.trial.mine ? '' : '<button class="big" data-act="scan">Scan a site</button>'}
  ${healthCard(st)}
  <div class="card dark"><h3>Players</h3><ul class="list">${st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}"><span class="nm">${esc(p.name)}${p.id === me.id ? ' (you)' : ''}</span><span class="small muted">${p.alive ? '' : `${CAUSE[p.cause]}${p.cause === 'vote' ? `, ${lvl(p.level)}` : ''}`}</span></li>`).join('')}</ul>
    <div style="height:10px"></div><button class="danger" data-act="sheet" data-sheet="vote"${me.called || st.trial || st.vote ? ' disabled' : ''}>Call a vote</button>
    <p class="small muted">${me.called ? 'You have used your one vote call.' : st.trial ? 'You can\'t call a vote during a trial.' : 'You can call one vote per game.'}</p></div>
  <div class="card dark"><h3>News</h3>${feedRows(st.feed)}</div>
  ${st.isHost ? `<button class="ghost" data-act="sheet" data-sheet="drop">Someone has to leave</button>` : ''}
  ${st.debug && st.isHost ? viewDebug(st) : ''}`;
}

// Everything private sits behind a tap, and looks the same for healthy and level 1 players.
function healthCard(st) {
  const me = st.me; const s = st.settings;
  if (!S.showMe) return '<button class="ghost" data-act="toggleMe">Check my health in private</button>';
  const l = me.level;
  const tests = Object.entries(me.tests);
  return `<div class="card me"><div class="row"><h3 style="margin:0">Your slide</h3><button class="small ghost fit" data-act="toggleMe">Hide</button></div>
    ${l ? `<div class="lvl">Level ${l}</div><p>${s['spread' + l]}% chance to infect each healthy player in a trial. You add ${st.points[l]} cure ${st.points[l] === 1 ? 'point' : 'points'}.</p>${l >= 3 ? '<p>You contaminate every site where you do a task.</p>' : ''}<p>${l === 5 ? '<b>The disease will kill you soon.</b>' : 'Your level rises every few minutes.'}</p>
      ${me.suppressed ? '<p class="small">You have used your suppressant.</p>' : l >= 2 ? `<button data-act="suppress"${st.supplies < s.suppressCost ? ' disabled' : ''}>Take a suppressant (${s.suppressCost} supplies)</button><p class="small muted">Drops you one level. Once per game. Everyone sees the supplies fall, but not who took them.</p>` : ''}`
      : '<div class="lvl">No symptoms</div><p>You could be healthy, or level 1 without knowing it.</p>'}
    <p><b>Test kits:</b> ${me.kits || 'none'}</p>${me.kits ? '<button class="ghost" data-act="sheet" data-sheet="kit">Use a test kit</button>' : ''}
    ${tests.length ? `<ul class="list">${tests.map(([id, t]) => `<li><span>${esc(nameOf(id))}</span><span class="small">${t.infected ? 'infected' : 'not infected'} at ${mmss(t.at - st.startedAt)}</span></li>`).join('')}</ul>` : ''}
    ${st.inbox.length ? `<h3 style="margin-top:12px">Private messages</h3>${feedRows(st.inbox.slice(-6))}` : ''}</div>`;
}

const fullRows = (st, extra = () => '') => `<ul class="list">${st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}" style="flex-wrap:wrap"><span class="nm">${esc(p.name)}</span><span><span class="chip ${p.level ? 'sick' : ''}">${p.level ? `level ${p.level}` : 'healthy'}</span>${p.first ? ' <span class="chip">first strain</span>' : ''}</span>${extra(p)}</li>`).join('')}</ul>`;

function viewSpectator(st) {
  return `<header class="label"><h1>You are dead</h1><p>You can see everything, but you can't help. <b>Don't tell the living.</b></p></header>${cureBar(st)}${stats(st)}${trialCard(st)}
  ${st.vote ? `<div class="card alert"><h3>Vote on ${esc(nameOf(st.vote.target))}</h3><p>Called by ${esc(nameOf(st.vote.caller))}. ${cd(st.vote.deadline)}</p></div>` : ''}
  <div class="card dark"><h3>Everyone</h3>${fullRows(st)}</div>
  <div class="card dark"><h3>Contaminated sites</h3>${st.taints.length ? `<ul class="list">${st.taints.map((t) => `<li><span>${esc(siteName(t.site))}, by ${esc(t.by)}</span>${cd(t.until)}</li>`).join('')}</ul>` : '<p class="muted">None right now.</p>'}</div>
  <div class="card dark"><h3>Everything that has happened</h3>${feedRows(st.events)}</div>`;
}

function viewOver(st) {
  const cure = st.result.winner === 'cure';
  const line = (p) => `<div class="small muted" style="flex:1 0 100%">${[
    cure ? (p.alive ? 'Won' : 'Lost') : 'Lost', !p.alive && `${CAUSE[p.cause]} at ${mmss(p.diedAt)}`,
    p.infection && `caught it at ${mmss(p.infection.at)}: ${p.infection.how}${p.infection.by ? ` with ${esc(p.infection.by)}` : ''}`,
    p.lies && `${p.lies} ${p.lies === 1 ? 'lie' : 'lies'} in trials`, p.suppressed && 'took a suppressant', `${p.done} solo tasks`].filter(Boolean).join(' · ')}</div>`;
  return `${slab(`<h1>${cure ? 'Cured' : 'Wiped out'}</h1><p>${esc(st.result.text)}</p>`, cure ? 0 : 1, '', 9)}<p class="cured"><b>${Math.min(st.cure, st.cureTarget)} of ${st.cureTarget} cured</b></p>
  <div class="card"><h3>The truth</h3>${fullRows(st, line)}</div>
  ${st.isHost ? '<button class="big" data-act="lobby">Back to the lobby</button>' : '<p class="center muted">The host can start another game.</p>'}
  <div class="card dark"><h3>The whole game, latest first</h3>${feedRows(st.timeline)}</div><button class="ghost" data-act="leave">Leave game</button>`;
}

function viewDebug(st) {
  const b = (cmd, label, x = '') => `<button class="small ghost" data-act="dcmd" data-cmd="${cmd}"${x}>${label}</button>`;
  return `<div class="card dark"><h3>Debug</h3><label class="check"><input type="checkbox" data-toggle="debugAuto"${st.botsAuto ? ' checked' : ''}> Bots act on their own</label>
    <p class="small muted">Pretend to scan a site</p><div class="dbg">${st.siteNames.map((_, i) => `<button class="small ghost" data-act="dscan" data-site="${i + 1}">${i + 1}</button>`).join('')}</div>
    <p class="small muted">Call a trial with you in it</p><div class="dbg">${['describe', 'sync', 'sequence', 'steady'].map((k) => b('trial', k, ` data-type="${k}"`)).join('')}</div>
    <div class="dbg">${b('supplies', '+5 supplies')}${b('cure', '+5 cure')}</div>
    <ul class="list">${st.players.filter((p) => p.alive).map((p) => { const id = ` data-id="${p.id}"`; return `<li style="display:block"><b>${esc(p.name)}</b> <span class="small muted">${lvl(p.level)}${p.first ? ', first strain' : ''}${p.level && !p.known ? ', doesn\'t know' : ''}</span>
      <div class="dbg">${p.bot ? `<button class="small" data-act="playAs"${id}>Play as</button>` : ''}${[0, 1, 2, 3, 4, 5].map((l) => b('level', l ? 'L' + l : 'Healthy', `${id} data-value="${l}"`)).join('')}${b('kit', '+ Kit', id)}${b('botVote', 'Bot votes', id)}${b('kill', 'Kill', id)}</div></li>`; }).join('')}</ul>
    <h3>Full timeline</h3>${feedRows((st.events || []).slice(-40))}</div>`;
}

// ---------- full-screen overlay: votes, then trials, then trial results, then solo tasks ----------

function renderOverlay() {
  const st = S.st; const el = $('#task');
  let html = null;
  const live = st && st.phase === 'running' && st.me.alive && st.me.briefed;
  if (live && st.vote) html = voteScreen(st);
  else if (live && st.trial && st.trial.mine && st.trial.stage !== 'gather') {
    if (st.trial.stage === 'task') { el.hidden = false; return trialTask(st.trial); }
    html = declareScreen(st);
  } else if (live && S.trialResult) {
    const l = S.trialResult;
    html = `<div class="sheet task"><div class="where">Trial results</div><div class="result-big ${l.ok ? 'ok' : 'bad'}">${l.ok ? `+${l.points} cure` : 'Task failed'}</div>${resultLines(l, false)}<p class="muted">Anyone healthy in this trial may have been infected.</p><button data-act="closeResult">Close</button></div>`;
  } else if (live && S.solo) { el.hidden = false; return renderSolo(); }
  S.ui = null;
  el.hidden = !html; if (el.innerHTML !== html) el.innerHTML = html || '';
}

function voteScreen(st) {
  const v = st.vote; const target = esc(nameOf(v.target)); const mine = v.target === st.me.id;
  let body;
  if (v.stage === 'gather') body = `<p>Everyone to <b>${esc(siteName(st.meetingSite))}</b>.</p><p class="clock">${cd(v.deadline)}</p><p>${v.here.length} of ${v.total} here</p><button class="big" data-act="voteMove" data-move="here"${v.mine.here ? ' disabled' : ''}>${v.mine.here ? 'Waiting for the others' : 'I\'m here'}</button>`;
  else if (v.stage === 'talk') body = `<p>${mine ? 'Make your case.' : `Should ${target} go?`} Talk it out.</p><p class="clock">${cd(v.deadline)}</p><p>${v.ready} of ${v.total} ready to vote</p><button data-act="voteMove" data-move="ready"${v.mine.ready ? ' disabled' : ''}>${v.mine.ready ? 'Waiting for the others' : 'I\'m ready to vote'}</button>`;
  else body = `<p>Your vote is secret. It takes ${v.need} of ${v.total} to remove ${mine ? 'you' : target}. Not voting counts as no.</p><p class="clock">${cd(v.deadline)}</p>${v.mine.cast ? `<p>Vote sent. ${v.cast} of ${v.total} have voted.</p>` : `<button class="big danger" data-act="cast" data-yes="1">Vote ${mine ? 'yourself' : 'them'} out</button><button class="big stay" data-act="cast">Let ${mine ? 'yourself' : 'them'} stay</button>`}`;
  return `<div class="slide rim">${specimen('rim', 0.5)}<div class="plate"><b>${esc(nameOf(v.caller))} called a vote</b><h1>${mine ? 'You' : target}</h1></div></div><div class="sheet votes center">${body}<p class="muted">The disease and every timer are paused.</p></div>`;
}

function declareScreen(st) {
  const t = st.trial;
  const done = t.declared.includes(st.me.id);
  return `<div class="sheet task"><div class="where">Cure trial at ${esc(siteName(t.site))}</div><h2 style="margin-top:14px">Declare your level</h2>
    <p>Everyone will see it. A wrong declaration halves the cure points.</p><p class="clock">${cd(t.deadline)}</p>
    ${done ? `<p style="margin-top:40px">Declared. Waiting for ${names(t.members.filter((id) => !t.declared.includes(id)))}.</p>`
      : `<button class="big stay" data-act="declare" data-level="0">Healthy</button><p>or infected, level</p><div class="levels">${[1, 2, 3, 4, 5].map((l) => `<button data-act="declare" data-level="${l}" aria-label="Level ${l}">${l}</button>`).join('')}</div>`}
    <p class="muted">This trial needs level ${t.required} or higher.</p></div>`;
}

// ---------- trial group tasks ----------

// A cell, drawn from whichever features this phone is allowed to see.
function cellSvg(c) {
  const OUT = { round: (a) => [Math.cos(a) * 52, Math.sin(a) * 52], oval: (a) => [Math.cos(a) * 66, Math.sin(a) * 38], bean: (a) => { const r = 52 - 26 * Math.exp(-Math.pow((((a + Math.PI / 2 + Math.PI) % (2 * Math.PI)) - Math.PI) / 0.55, 2)); return [Math.cos(a) * r * 1.22, Math.sin(a) * r]; }, triangle: (a) => { const r = 48 + 14 * Math.cos(3 * (a + Math.PI / 2)); return [Math.cos(a) * r, Math.sin(a) * r + 5]; } };
  const f = c.shape ? OUT[c.shape] : OUT.round;
  const N = c.edge === 'spiky' ? 32 : 60;
  const pts = Array.from({ length: N }, (_, i) => { const [x, y] = f(2 * Math.PI * i / N); const k = c.edge === 'spiky' && i % 2 ? 1.28 : 1; return `${(x * k).toFixed(1)},${(y * k).toFixed(1)}`; }).join(' ');
  const nuc = { 1: [[0, 0]], 2: [[-16, 0], [16, 0]], 3: [[-15, 9], [15, 9], [0, -14]], 4: [[-15, -11], [15, -11], [-15, 13], [15, 13]] }[c.nuclei] || [];
  const tails = Array.from({ length: c.tails || 0 }, (_, i) => { const x = (i - (c.tails - 1) / 2) * 24; return `<path d="M${x} 38q-12 14 0 26t0 26" />`; }).join('');
  return `<svg viewBox="-100 -88 200 184" aria-hidden="true"><g fill="none" stroke="#2a0a4d" stroke-width="6" stroke-linecap="round">${tails}</g>
    <polygon points="${pts}" fill="${c.shape ? '#ff9fc2' : '#fff'}" stroke="#2a0a4d" stroke-width="${c.shape ? 6 : 2}" stroke-linejoin="round"${c.edge === 'dashed' ? ' stroke-dasharray="13 9"' : ''}/>
    <g fill="#2a0a4d">${nuc.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="9"/>`).join('')}</g></svg>`;
}

const group = (data) => act('group', { data });
function trialTask(t) {
  const el = $('#task'); const g = t.g;
  const head = `<div class="where">${esc(t.name)}</div><p class="clock">${cd(t.deadline)}</p>`;
  const key = `${t.id}`;
  if (t.type === 'sync' || t.type === 'steady') { // these buttons must survive updates mid-press
    if (S.ui !== key || !$('#gbtn')) {
      S.ui = key; S.hold = null;
      el.innerHTML = `<div class="sheet task"><div class="where">${esc(t.name)}</div><p class="clock">${cd(t.deadline)}</p><p id="ghelp"></p><div class="hold" id="gbtn" role="button" tabindex="0"></div><p id="gstat"></p><p id="glast"></p></div>`;
      const b = $('#gbtn');
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      if (t.type === 'sync') b.addEventListener('pointerdown', (e) => { e.preventDefault(); if (!S.st.trial.g.pressed) { b.classList.add('down'); buzz([30]); group({}); } });
      else {
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); const r = S.st.trial.g.round; if (S.hold === r) return; S.hold = r; try { b.setPointerCapture(e.pointerId); } catch {} b.classList.add('down'); buzz([30]); group({ move: 'down', round: r }); });
        const up = () => { if (!S.hold) return; const r = S.hold; S.hold = null; b.classList.remove('down'); group({ move: 'up', round: r }); };
        for (const n of ['pointerup', 'pointercancel']) b.addEventListener(n, up);
      }
    }
    const b = $('#gbtn'); const stat = $('#gstat');
    $('#glast').textContent = g.last ? `Last try: ${g.last}` : '';
    if (t.type === 'sync') {
      $('#ghelp').textContent = 'Count down out loud and all press at the same moment, within one second.';
      b.classList.toggle('down', g.pressed); b.textContent = g.pressed ? 'Pressed' : 'Inject'; stat.textContent = `${g.count} of ${g.total} pressed · ${g.tries} ${g.tries === 1 ? 'try' : 'tries'} left`;
    } else {
      if (S.hold && S.hold !== g.round) { S.hold = null; b.classList.remove('down'); }
      $('#ghelp').textContent = 'Everyone holds. When the button turns pink, let go straight away.';
      stat.textContent = `${g.down} of ${g.total} holding · ${g.tries} ${g.tries === 1 ? 'try' : 'tries'} left`;
      steadyCue();
    }
    return;
  }
  S.ui = null;
  if (t.type === 'describe') {
    el.innerHTML = `<div class="sheet task">${head}${g.part ? `<p>Describe this out loud so <b>${esc(g.picker)}</b> can find it. Don't show your screen.</p><p class="muted">${g.part.shape && g.part.nuclei ? 'Describe its shape, edge, dots and tails.' : g.part.shape ? 'You only see its shape and edge.' : 'You only see its dots and tails.'}</p><div class="sample">${cellSvg(g.part)}</div>`
      : `<p>Listen to ${esc(g.describers.join(' and '))}, then pick the matching cell. You get one try.</p>${g.botSays.map((x) => `<p class="card">${esc(x)}</p>`).join('')}<div class="opts eight">${g.options.map((c, i) => `<button data-act="pickCell" data-i="${i}" aria-label="Cell ${i + 1}">${cellSvg(c)}</button>`).join('')}</div>`}</div>`;
  } else {
    el.innerHTML = `<div class="sheet task">${head}<p>Play every vial from lowest to highest. <b>No talking.</b></p><div class="vials">${g.mine.map((n, i) => `<div class="bigvial ${i ? '' : 'next'}">${n}</div>`).join('') || '<p>You have none left.</p>'}</div>
      ${g.mine.length ? `<button class="big" data-act="playVial">Play ${g.mine[0]}</button>` : ''}<p>Played: <b>${g.played.join(', ') || 'none yet'}</b></p><p>${g.left.map((x) => `${esc(x.name)}: ${x.n} left`).join('<br>')}</p><p>${g.lives > 1 ? 'One mistake allowed.' : '<b>No more mistakes.</b>'} ${esc(g.last || '')}</p></div>`;
  }
}
// The cue is drawn by each phone at the same moment, using the server's clock.
function steadyCue() {
  const t = S.st && S.st.trial; const b = $('#gbtn');
  if (!b || !t || t.type !== 'steady' || !t.g) return;
  const g = t.g; const cue = g.cueAt && now() >= g.cueAt;
  if (cue && !b.classList.contains('cue')) buzz([80]);
  b.classList.toggle('cue', !!cue && !g.off);
  b.textContent = g.off ? 'Done' : cue ? 'Let go!' : g.cueAt ? 'Keep holding' : S.hold ? 'Holding' : 'Hold';
}
setInterval(steadyCue, 40);

// ---------- solo tasks ----------

const SOLO_HELP = {
  pipette: 'Stop the marker inside the light zone, three times.', culture: 'Memorise the colonies, then pick the matching dish. Two rounds.',
  centrifuge: 'Tap left and right to keep the ball inside the dashed ring for 12 seconds.', vials: 'Tap the vials from lowest to highest. One mistake fails it.', microscope: 'Find the odd cell on each slide. Three slides.',
};
function openSolo() { S.solo = true; S.play = null; renderOverlay(); }
function closeSolo() { if (S.play) { clearInterval(S.play.timer); cancelAnimationFrame(S.play.raf); } const was = S.solo; S.solo = false; S.play = null; if (was) { $('#task').hidden = true; $('#task').innerHTML = ''; } }
function renderSolo() {
  const el = $('#task'); const s = S.st.me.solo; const p = S.play;
  if (p && !p.result) return; // the mini-game is drawing itself
  if (p) {
    const r = p.result;
    el.innerHTML = `<div class="sheet task"><div class="where">${esc(p.site)}</div><div class="result-big ${r.ok ? 'ok' : 'bad'}">${r.ok ? 'Task done' : 'Task failed'}</div>
      <p>${r.ok ? (r.supply ? 'That earned the group 1 supply.' : 'One step closer to the next supply.') : 'Nothing earned. Try another site.'}</p>${r.kit ? '<p class="card"><b>You found a test kit.</b> It\'s with your health check.</p>' : ''}<button data-act="closeSolo">Close</button></div>`;
    return;
  }
  if (!s) { el.innerHTML = '<div class="sheet task"><p>Opening the site…</p></div>'; return; }
  el.innerHTML = `<div class="sheet task"><div class="where">${esc(siteName(s.site))}</div><h2 style="margin:18px 0">${esc(s.name)}</h2><p>${SOLO_HELP[s.type]}</p><div style="height:20px"></div><button class="big" data-act="startSolo">${s.started ? 'Try again' : 'Start'}</button><button class="ghost" data-act="leaveSolo">${s.started ? 'Give up' : 'Leave'}</button></div>`;
}
async function startSolo() {
  const s = S.st.me.solo;
  const j = await act('startSolo');
  if (!j || !S.solo) return;
  const p = S.play = { site: siteName(s.site), z: j.reply.puzzle };
  GAMES[j.reply.type](p, $('#task'));
}
async function submitSolo(p, answer) {
  if (p.sent || S.play !== p) return;
  p.sent = true; clearInterval(p.timer); cancelAnimationFrame(p.raf);
  const j = await act('submitSolo', { answer });
  if (S.play !== p) return;
  if (!j) { closeSolo(); return render(); }
  p.result = j.reply;
  buzz(p.result.ok ? [60] : [200, 60, 200]); Sound.play(p.result.ok ? 'success' : 'fail');
  renderOverlay();
}
const screen = (p, title, body) => `<div class="sheet task"><div class="where">${esc(p.site)}</div><p>${title}</p>${p.z.limitMs ? '<div class="tbar"><div id="tbar"></div></div>' : ''}${body}</div>`;
function limit(p, ms) {
  const t0 = performance.now();
  p.timer = setInterval(() => { const left = 1 - (performance.now() - t0) / ms; const b = $('#tbar'); if (b) b.style.width = Math.max(0, left * 100) + '%'; if (left <= 0) submitSolo(p, null); }, 60);
}
const GAMES = {
  pipette(p, el) {
    const out = [];
    limit(p, p.z.limitMs);
    const round = () => {
      const r = p.z.rounds[out.length]; const t0 = performance.now(); let pos = 0;
      el.innerHTML = screen(p, `Drop ${out.length + 1} of 3`, `<div class="track"><div class="zone" style="left:${r.start}%;width:${r.width}%"></div><div class="mark"></div></div><button class="big" id="stop">Stop</button>`);
      const mark = $('.mark', el);
      cancelAnimationFrame(p.raf);
      const step = () => { const x = ((performance.now() - t0) / 1000 * r.speed) % 2; pos = (x < 1 ? x : 2 - x) * 100; mark.style.left = pos + '%'; p.raf = requestAnimationFrame(step); };
      step();
      $('#stop').addEventListener('pointerdown', () => { out.push(pos); const hit = pos >= r.start - 1 && pos <= r.start + r.width + 1; if (!hit || out.length === 3) return submitSolo(p, out); buzz([30]); round(); });
    };
    round();
  },
  culture(p, el) {
    const out = [];
    const dish = (pat) => `<div class="mini">${Array.from({ length: 16 }, (_, i) => `<i class="${pat.includes(i) ? 'on' : ''}"></i>`).join('')}</div>`;
    const round = () => {
      const r = p.z.rounds[out.length];
      el.innerHTML = screen(p, `Dish ${out.length + 1} of 2. Remember it.`, `<div style="width:260px;margin:30px auto">${dish(r.pattern)}</div>`);
      p.timer = setTimeout(() => {
        if (S.play !== p) return;
        el.innerHTML = screen(p, 'Which one was it?', `<div class="opts">${r.options.map((o, i) => `<button data-i="${i}" aria-label="Dish ${i + 1}">${dish(o)}</button>`).join('')}</div>`);
        $$('[data-i]', el).forEach((b) => b.addEventListener('click', () => { out.push(Number(b.dataset.i)); if (out[out.length - 1] !== r.answer || out.length === 2) submitSolo(p, out); else round(); }));
      }, p.z.showMs);
    };
    round();
  },
  centrifuge(p, el) {
    el.innerHTML = screen(p, 'Keep the ball inside the ring.', '<div class="rotor"><div class="safe"></div><div class="ball"></div></div><p class="clock" id="left"></p><div class="row"><button class="big" data-d="-1">Left</button><button class="big" data-d="1">Right</button></div>');
    let x = 0; let v = 0; let last = performance.now(); const t0 = last; const ball = $('.ball', el);
    $$('[data-d]', el).forEach((b) => b.addEventListener('pointerdown', () => { v += Number(b.dataset.d) * 38; }));
    const step = (t) => {
      const dt = Math.min(0.05, Math.max(0, (t - last) / 1000)); last = t; const s = (t - t0) / 1000;
      v += (Math.sin(s * 1.7 + p.z.wobble) * 34 + Math.sin(s * 0.9 + p.z.wobble * 2) * 26 + x * 0.9) * dt; v *= 1 - 0.7 * dt; x += v * dt;
      ball.style.transform = `translate(${x}px, ${Math.sin(s * 5) * 5}px)`;
      $('#left').textContent = Math.max(0, p.z.holdMs / 1000 - s).toFixed(1);
      if (Math.abs(x) > 62) return submitSolo(p, false);
      if (s * 1000 >= p.z.holdMs) return submitSolo(p, true);
      p.raf = requestAnimationFrame(step);
    };
    p.raf = requestAnimationFrame(step);
  },
  vials(p, el) {
    const out = []; const order = p.z.vials.slice().sort((a, b) => a - b);
    el.innerHTML = screen(p, 'Lowest to highest.', `<div class="cells" style="grid-template-columns:repeat(3,1fr)">${p.z.vials.map((n) => `<button data-n="${n}" style="font:400 28px var(--display)">${n}</button>`).join('')}</div>`);
    limit(p, p.z.limitMs);
    $$('[data-n]', el).forEach((b) => b.addEventListener('click', () => { const n = Number(b.dataset.n); if (out.includes(n)) return; out.push(n); b.className = 'on'; if (n !== order[out.length - 1] || out.length === order.length) submitSolo(p, out); }));
  },
  microscope(p, el) {
    const out = [];
    const kinds = [[{ shape: 'round', edge: 'smooth', nuclei: 2, tails: 0 }, { shape: 'round', edge: 'smooth', nuclei: 3, tails: 0 }], [{ shape: 'oval', edge: 'smooth', nuclei: 1, tails: 0 }, { shape: 'oval', edge: 'dashed', nuclei: 1, tails: 0 }], [{ shape: 'bean', edge: 'smooth', nuclei: 1, tails: 2 }, { shape: 'bean', edge: 'smooth', nuclei: 1, tails: 3 }]];
    limit(p, p.z.limitMs);
    const round = () => {
      const r = p.z.rounds[out.length]; const [a, b] = kinds[r.kind];
      el.innerHTML = screen(p, `Slide ${out.length + 1} of 3. Find the odd one.`, `<div class="cells" style="grid-template-columns:repeat(${Math.sqrt(r.n)},1fr);gap:4px">${Array.from({ length: r.n }, (_, i) => `<button data-i="${i}" aria-label="Cell ${i + 1}" style="background:var(--pale)">${cellSvg(i === r.odd ? b : a)}</button>`).join('')}</div>`);
      $$('[data-i]', el).forEach((x) => x.addEventListener('click', () => { out.push(Number(x.dataset.i)); if (out[out.length - 1] !== r.odd || out.length === 3) submitSolo(p, out); else round(); }));
    };
    round();
  },
};

// ---------- sheets, cards and scanner ----------

const SHEETS = {
  vote: { title: 'Vote on whom?', note: 'You can do this once per game. If more than half vote yes, they die and lose.', act: 'callVote', ask: (n) => `Call your one vote on ${n}?` },
  kit: { title: 'Test whom?', note: 'You\'ll learn if they are infected, but not their level. They won\'t be told.', act: 'useKit', self: true },
  drop: { title: 'Who has to leave?', note: 'They are removed from the game. This doesn\'t cause an outbreak or reveal their level.', act: 'dropPlayer', self: true, ask: (n) => `Remove ${n} from the game?` },
};
function openSheet(n) { S.sheet = n; $('#sheet').hidden = false; renderSheet(); }
function closeSheet() { S.sheet = null; $('#sheet').hidden = true; $('#sheet').innerHTML = ''; }
function renderSheet() {
  if (S.sheet === 'cards') return;
  const c = SHEETS[S.sheet]; const st = S.st;
  if (!c || !st || st.phase !== 'running' || !st.me.alive || st.vote) return closeSheet();
  $('#sheet').innerHTML = `<div class="sheet"><h2>${c.title}</h2><p>${c.note}</p><div class="pick-list">${st.players.filter((p) => p.alive && (c.self || p.id !== st.me.id)).map((p) => `<button data-act="target" data-id="${p.id}">${esc(p.name)}${p.id === st.me.id ? ' (you)' : ''}</button>`).join('')}</div><button class="ghost" data-act="closeSheet">Cancel</button></div>`;
}
async function openCards() {
  try {
    const c = await post('/api/cards', { game: S.sess.game, secret: S.sess.secret });
    const qr = (txt) => { const q = qrcode(0, 'M'); q.addData(txt); q.make(); return q.createSvgTag({ scalable: true, margin: 2 }); };
    S.sheet = 'cards'; $('#sheet').hidden = false;
    $('#sheet').innerHTML = `<div class="sheet"><div class="no-print"><h2>QR cards</h2><p>Site 1 to Site ${c.sites.length}. They match any Site cards you've already printed.</p><button data-act="print">Print</button><button class="ghost" data-act="closeSheet">Close</button></div><div class="print-grid">${c.sites.map((s) => `<div class="print-card">Site ${s.n}${qr(c.prefix + s.code)}</div>`).join('')}</div></div>`;
  } catch (e) { toast(e.message, 'error'); }
}
function openScanner() {
  const ov = $('#scanner');
  ov.hidden = false;
  ov.innerHTML = '<div class="sheet"><h2>Scan a site</h2><div id="reader"></div><div style="height:12px"></div><button class="ghost" data-act="closeScan">Cancel</button></div>';
  const no = (t) => { const r = $('#reader'); if (r) r.innerHTML = `<p class="center" style="padding:40px 14px">${t}</p>`; S.scanner = null; };
  if (!window.Html5Qrcode) return no('The scanner didn\'t load. Check your connection and refresh the page.');
  S.scanner = new Html5Qrcode('reader', { verbose: false });
  S.scanner.start({ facingMode: 'environment' }, { fps: 12, qrbox: { width: 230, height: 230 } }, scanned, () => {}).catch(() => no('The camera didn\'t open. Allow camera access for this site, then try again.'));
}
async function closeScanner() {
  const sc = S.scanner; S.scanner = null;
  if (sc) { try { await sc.stop(); } catch {} try { sc.clear(); } catch {} }
  $('#scanner').hidden = true; $('#scanner').innerHTML = '';
}
async function scanned(txt) {
  if (S.scanBusy) return;
  S.scanBusy = true; buzz([40]); Sound.play('click');
  await closeScanner();
  arrived(await act('scan', { code: txt }));
  S.scanBusy = false;
}
function arrived(j) { if (!j || !j.reply) return; if (j.reply.solo) openSolo(); else toast('You\'re checked in for the trial.', 'good'); }

// ---------- taps ----------

const TAPS = {
  async create() { return TAPS.enter('/api/create', {}); },
  async join() { return TAPS.enter('/api/join', { game: $('#code').value.trim() }); },
  async enter(path, extra) {
    const name = $('#name').value.trim();
    if (!name) return toast('Enter your name first.', 'error');
    store.set('name', name);
    try { const j = await post(path, { name, ...extra }); history.replaceState(null, '', '/'); saveSess({ game: j.game, secret: j.secret }); connect(); } catch (e) { toast(e.message, 'error'); }
  },
  leave() { if (S.st && S.st.phase === 'running' && !confirm('Leave this game?')) return; saveSess(null); saveHostSess(null); closeAll(); Sound.setActive(false); connect(); },
  kick: (d) => act('kick', { id: d.id }), addBot: () => act('addBot'), start: () => act('start'), lobby: () => act('lobby'), resetSettings: () => act('resetSettings'), sites: (d) => act('settings', { values: { sites: S.st.settings.sites + Number(d.by) } }), firstInfected: (d) => act('settings', { values: { firstInfected: Number(d.n) } }),
  briefed() { Sound.play('start'); return act('briefed'); },
  mute() { Sound.setMuted(!Sound.isMuted()); render(); },
  toggleMe() { S.showMe = !S.showMe; render(); },
  scan: openScanner, closeScan: closeScanner, cards: openCards, print: () => window.print(),
  sheet: (d) => openSheet(d.sheet), closeSheet,
  async target(d) { const c = SHEETS[S.sheet]; if (c.ask && !confirm(c.ask(nameOf(d.id)))) return; closeSheet(); return act(c.act, c.act === 'dropPlayer' ? { id: d.id } : { target: d.id }); },
  suppress() { if (confirm('Take your one suppressant?')) return act('suppress'); },
  declare: (d) => act('declare', { level: Number(d.level) }),
  pickCell: (d) => group({ pick: Number(d.i) }), playVial() { buzz([30]); return group({}); },
  voteMove: (d) => act('vote', { move: d.move }), cast: (d) => act('vote', { move: 'cast', yes: !!d.yes }),
  closeResult() { S.trialResult = null; renderOverlay(); },
  openSolo, startSolo, closeSolo() { closeSolo(); render(); },
  async leaveSolo() { await act('leaveSolo'); closeSolo(); render(); },
  async dscan(d) { arrived(await act('debugScan', { site: Number(d.site) })); },
  dcmd: (d) => act('debugCmd', { cmd: d.cmd, id: d.id, value: d.value, groupType: d.type }),
  async playAs(d) { const j = await act('debugAs', { id: d.id }); if (!j) return; closeAll(); saveHostSess(S.hostSess || S.sess); saveSess({ game: S.sess.game, secret: j.reply.secret }); connect(); },
  async backHost() { await act('debugRelease'); closeAll(); saveSess(S.hostSess); saveHostSess(null); connect(); },
};
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled || S.busy === b.dataset.act) return;
  S.busy = b.dataset.act;
  try { await TAPS[b.dataset.act]({ ...b.dataset }); } finally { S.busy = null; }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.site && el.tagName === 'INPUT') return act('siteName', { site: Number(el.dataset.site), name: el.value });
  if (el.dataset.setting) return act('settings', { values: { [el.dataset.setting]: el.value } });
  if (el.id === 'meet') return act('meetingSite', { site: Number(el.value) });
  if (el.dataset.toggle) return act(el.dataset.toggle, { on: el.checked });
  if (el.dataset.force) return act('forceFirst', { id: el.dataset.force, on: el.checked });
});
setInterval(() => {
  $$('[data-cd]').forEach((el) => { el.textContent = mmss(Number(el.dataset.cd) - now()); });
  $$('[data-up]').forEach((el) => { el.textContent = mmss(now() - Number(el.dataset.up)); });
}, 500);
// Keeps a free Render server awake during a game.
setInterval(() => { if (S.sess && !document.hidden) fetch('/healthz', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);

S.sess = store.get('sess'); S.hostSess = store.get('host');
if (S.hostSess && (!S.sess || S.hostSess.game !== S.sess.game)) saveHostSess(null);
connect();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
