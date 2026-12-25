// Shared by Astrobytes games: connections between phones, saved games and the common screens.
// Each game provides APP (its name and settings), Game (its rules, in game.js) and render().
"use strict";
const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
let seat = null, state = null, room = null, errTimer, removing = null, removeTimer, editing = false;

function showError(msg) {
  (document.querySelector('dialog[open]') || document.body).append($('err')); // an open dialog covers the page
  $('err').textContent = msg; $('err').hidden = false;
  clearTimeout(errTimer); errTimer = setTimeout(() => $('err').hidden = true, 3500);
}

// ---- Connections. The host's phone runs the game and every other phone connects to it. ----
// PeerJS's public server only introduces the phones; the game then travels directly between them.
const PEER_OPTIONS = {};
const peerName = code => `astrobytes-${APP.key}-${code}`;  // APP loads after this file
const BEAT = 3000, SILENCE = 10000;   // how often to say "still here", and when to assume a phone is gone
const RETRY = 3000, GIVE_UP = 15000;
let peer = null, link = null, heard = 0, retryTimer, joinTimer, joining = null;
const guests = new Map();             // connection -> { token, heard }

function setStatus(text) {
  $('offlineText').textContent = text || ''; $('offline').hidden = !text;
  if (state) render();
}

function disconnect() {
  clearTimeout(retryTimer); clearTimeout(joinTimer);
  joining = null; link = null; guests.clear();
  const old = peer; peer = null; old?.destroy();
}

// --- Host ---
function hostGame(game) {
  disconnect();
  room = game;
  const me = room.players.find(p => p.id === room.host);
  for (const p of room.players) p.online = p === me || !!p.noPhone;
  seat = { code: room.code, token: me.token };
  history.replaceState(null, '', '#' + room.code);
  update();
  openHostPeer();
}

function openHostPeer() {
  clearTimeout(retryTimer);
  const old = peer; peer = null; old?.destroy();
  guests.clear();
  for (const p of room.players) p.online = p.id === room.host || !!p.noPhone;
  // The saved token lets this phone reclaim the same code after a reload.
  const mine = peer = new Peer(peerName(room.code), { ...PEER_OPTIONS, token: room.peerToken });
  const retry = () => { if (peer === mine) { clearTimeout(retryTimer); retryTimer = setTimeout(checkHost, RETRY); } };
  mine.on('open', () => { if (peer === mine) setStatus(''); });
  mine.on('connection', conn => {
    conn.on('data', msg => { if (peer === mine) fromGuest(conn, msg); });
    conn.on('close', () => dropGuest(conn));
    conn.on('error', () => dropGuest(conn));
  });
  mine.on('disconnected', () => { if (peer === mine) { setStatus('Offline. New players can’t join yet…'); retry(); } });
  mine.on('error', err => { if (peer === mine && (mine.disconnected || mine.destroyed)) { setStatus('Connecting…'); retry(); } });
}

function checkHost() {
  if (!room) return;
  if (!peer || peer.destroyed || !peer.id) openHostPeer();
  else if (peer.disconnected) { try { peer.reconnect(); } catch { openHostPeer(); } }
}

const tell = (conn, msg) => { try { if (conn.open) conn.send(msg); } catch {} };

function fromGuest(conn, msg) {
  if (!msg || typeof msg !== 'object') return;
  let guest = guests.get(conn);
  if (guest) guest.heard = Date.now();
  try {
    if (msg.type === 'join' || msg.type === 'resume') {
      if (guest) return;
      if (msg.type === 'join') freeSeat(msg.name);
      const player = msg.type === 'join' ? Game.join(room, msg.name) : room.players.find(p => p.token === msg.token && p.id !== room.host);
      if (!player) return tell(conn, { type: 'gone' });
      for (const [other, g] of guests) if (g.token === player.token) { guests.delete(other); other.close(); }
      guests.set(conn, { token: player.token, heard: Date.now() });
      player.online = true;
      tell(conn, { type: 'seat', token: player.token, name: player.name });
      update();
    } else if (msg.type === 'act' && guest) {
      const me = room.players.find(p => p.token === guest.token);
      if (!me) return;
      Game.act(room, me, msg.name, msg.body);
      update();
    }
  } catch (err) {
    if (!(err instanceof Game.GameError)) console.error(err);
    tell(conn, { type: 'error', text: err instanceof Game.GameError ? err.message : 'Something went wrong.' });
  }
}

// Someone back on another tab or phone, while the old one sits asleep: let go of the old one so the name is free.
function freeSeat(name) {
  const same = n => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase(), who = room.players.find(p => same(p.name) === same(name));
  for (const [conn, g] of guests) if (who && g.token === who.token && Date.now() - g.heard > BEAT + 1500) { dropGuest(conn); conn.close(); }
}

function dropGuest(conn) {
  const guest = guests.get(conn);
  if (!guest || !room) return;
  guests.delete(conn);
  const player = room.players.find(p => p.token === guest.token);
  if (player) { player.online = false; update(); }
}

// Save the game on this phone, then send everyone the new state.
function update() {
  remember(Game.view(room, room.players.find(p => p.id === room.host)), room);
  for (const [conn, guest] of guests) {
    const player = room.players.find(p => p.token === guest.token);
    if (player) tell(conn, { type: 'state', state: Game.view(room, player) });
    else { tell(conn, { type: 'gone' }); guests.delete(conn); setTimeout(() => conn.close(), 500); }
  }
  show(Game.view(room, room.players.find(p => p.id === room.host)));
}

// --- Guest ---
function joinGame(code, hello, name) {
  disconnect();
  room = null;
  joining = { code, hello, name };
  setStatus('Connecting…');
  // A first-time join gives up with a message. Someone with a seat keeps trying.
  if (hello.type === 'join') joinTimer = setTimeout(() => {
    home(code);
    showError("Can't reach that game. Check the code, that the host's page is open, and that you're on the same Wi-Fi.");
  }, GIVE_UP);
  dial();
}

function dial() {
  clearTimeout(retryTimer);
  if (!joining) return;
  const old = peer; link = null; peer = null; old?.destroy();
  const mine = peer = new Peer(PEER_OPTIONS);
  const retry = () => {
    if (peer !== mine) return;
    link = null;
    setStatus(seat ? 'Lost the host’s phone. Trying again…' : 'Connecting…');
    clearTimeout(retryTimer); retryTimer = setTimeout(dial, RETRY);
  };
  mine.on('error', retry);
  mine.on('open', () => {
    if (peer !== mine) return;
    const conn = mine.connect(peerName(joining.code), { reliable: true });
    retryTimer = setTimeout(retry, SILENCE);
    conn.on('open', () => {
      if (peer !== mine) return;
      clearTimeout(retryTimer);
      link = conn; heard = Date.now();
      conn.send(joining.hello);
    });
    conn.on('data', msg => { if (peer === mine) fromHost(msg); });
    conn.on('close', retry);
    conn.on('error', retry);
  });
}

function fromHost(msg) {
  heard = Date.now();
  if (msg.type === 'seat') {
    clearTimeout(joinTimer);
    seat = { code: joining.code, token: msg.token };
    joining.hello = { type: 'resume', token: msg.token };
    store.set(APP.key + '-' + seat.code, seat.token);
    store.set(APP.key + '-last', { saved: Date.now(), code: seat.code, name: msg.name });
    history.replaceState(null, '', '#' + seat.code);
  } else if (msg.type === 'state') { setStatus(''); show(msg.state); }
  else if (msg.type === 'error') {
    if (!seat) home(joining.code);
    showError(msg.text);
  } else if (msg.type === 'gone' && !seat && joining.name) {
    // The host took this seat out of the game. Join again under the same name.
    store.del(APP.key + '-' + joining.code);
    joining.hello = { type: 'join', name: joining.name }; joining.name = null;
    link.send(joining.hello);
  } else if (msg.type === 'gone') {
    const code = joining.code;
    store.del(APP.key + '-' + code); home(code);
    showError("You're not in that game anymore. Tap Join game to get back in.");
  }
}

setInterval(() => {
  const now = Date.now();
  if (room) for (const [conn, guest] of guests) {
    if (now - guest.heard > SILENCE) { dropGuest(conn); conn.close(); } else tell(conn, { type: 'beat' });
  } else if (link) {
    if (now - heard > SILENCE) dial(); else tell(link, { type: 'beat' });
  }
}, BEAT);

// --- Both ---
function act(name, body) {
  if (room) {
    try { Game.act(room, room.players.find(p => p.id === room.host), name, body); update(); return true; }
    catch (err) { showError(err instanceof Game.GameError ? err.message : 'Something went wrong.'); }
  } else if (link?.open) link.send({ type: 'act', name, body });
  else showError('Not connected to the host yet.');
}

function show(next) { state = next; render(); }

function home(code) {
  disconnect();
  seat = null; state = null; room = null; editing = false; closeForms(); setStatus('');
  for (const id of ['bar', 'lobby', 'game', 'table', 'history']) $(id).hidden = true;
  $('home').hidden = false;
  const unfinished = savedGame();
  $('resume').hidden = !unfinished;
  if (unfinished) $('resume').textContent = `Resume your game (${unfinished.code})`;
  $('openHistory').hidden = !pastGames().some(inHistory);
  const last = lastSeat();
  $('rejoin').hidden = !last;
  if (last) $('rejoin').textContent = `Rejoin ${last.code} as ${last.name}`;
  if (code) $('joinCode').value = code;
}

function lastSeat() {
  const last = store.get(APP.key + '-last'), token = last && store.get(APP.key + '-' + last.code);
  return token && Date.now() - last.saved < 24 * 3600 * 1000 ? { code: last.code, name: last.name, token } : null;
}

// ---- Games saved on this phone. ----
// The host's game in progress is always saved, so it can be resumed. Final scores stay only if someone taps Save.
const KEEP = 30;
const pastGames = () => { const g = store.get(APP.key + '-games'); return Array.isArray(g) ? g : []; };
const isKept = id => pastGames().some(g => g.id === id && g.kept);
const inHistory = g => g.kept || (g.room && g.phase !== 'lobby' && g.phase !== 'over');

function remember(view, fullGame, keep = false) {
  const entry = {
    id: view.gameId, saved: Date.now(), code: view.code, phase: view.phase, progress: view.progress,
    // Team games save a line for each team.
    players: (view.sides || view.players).map(p => ({ name: p.name, score: p.score, me: !!p.id && p.id === view.me })), count: view.players.length, room: fullGame,
    kept: view.phase === 'over' && (keep || isKept(view.gameId)),
  };
  store.set(APP.key + '-games', [entry, ...pastGames().filter(g => g.id !== entry.id && inHistory(g))].slice(0, KEEP));
}

// The host's most recent unfinished game, or the one with this code.
function savedGame(code) {
  const games = pastGames().filter(g => g.room);
  if (code) return games.find(g => g.code === code)?.room;
  return games.find(g => g.phase !== 'over' && Date.now() - g.saved < 24 * 3600 * 1000)?.room;
}

function drawHistory() {
  const games = pastGames().filter(inHistory);
  $('pastList').replaceChildren(...games.map(g => {
    const over = g.phase === 'over', ranked = [...g.players].sort((a, b) => b.score - a.score);
    const winners = ranked.filter(p => p.score === ranked[0].score).map(p => p.name);
    const box = el('details', null, 'past'), head = el('summary', over ? `${winners.join(' and ')} ${winners.length > 1 ? 'tied' : 'won'}` : `Unfinished${g.progress ? `: ${g.progress}` : ''}`);
    const when = new Date(g.saved).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    head.append(el('small', `${when}, ${g.count || g.players.length} players${g.room ? ', you hosted' : ''}`));
    const body = el('div'), scores = el('ol'), buttons = el('div', null, 'row');
    for (const p of ranked) {
      const li = el('li');
      li.append(el('span', p.name + (p.me ? ' (you)' : '')), el('b', p.score.toLocaleString()));
      scores.append(li);
    }
    if (!over) {
      const go = el('button', 'Resume', 'gold');
      go.onclick = () => hostGame(g.room);
      buttons.append(go);
    }
    const del = el('button', 'Delete');
    let sure = false;
    del.onclick = () => {
      if (!sure) { sure = true; del.textContent = 'Tap again to delete'; setTimeout(() => { sure = false; del.textContent = 'Delete'; }, 3000); return; }
      store.set(APP.key + '-games', pastGames().filter(x => x.id !== g.id));
      drawHistory();
    };
    buttons.append(del);
    body.append(scores, buttons); box.append(head, body);
    return box;
  }));
  if (!games.length) $('pastList').append(el('p', 'No past games on this phone.'));
}

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const list = names => names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ');
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);

// Someone the host can act for: no phone, or a phone that has dropped off.
const canActFor = (s, p) => s.host === s.me && p.id !== s.me && (p.noPhone || !p.online);
const nameOf = (s, p) => p.id === s.me ? 'You' : p.name;

function editButtons(li, s, p, i, count) {
  if (APP.ordered) for (const up of [true, false]) {
    const b = el('button', up ? '↑' : '↓', 'x move');
    b.setAttribute('aria-label', `Move ${p.name} ${up ? 'up' : 'down'}`);
    b.dataset.move = p.id; b.dataset.up = up ? 1 : '';
    b.disabled = i === (up ? 0 : count - 1);
    li.append(b);
  }
  if (p.id !== s.me && (s.phase === 'lobby' || !p.online || p.noPhone)) {
    const sure = removing === p.id, x = el('button', sure ? 'Remove?' : '✕', sure ? 'x sure' : 'x');
    x.setAttribute('aria-label', 'Remove ' + p.name);
    x.dataset.remove = p.id;
    li.append(x);
  } else li.append(el('span', null, 'x'));
}

function closeForms() { for (const d of document.querySelectorAll('dialog[open]')) d.close(); }

// Names are never cut off: shrink a long one until it fits on a line, then let it wrap.
function fitNames() {
  for (const n of document.querySelectorAll('#players .n')) {
    n.style.whiteSpace = 'nowrap'; n.style.fontSize = '';
    for (let size = 16; n.scrollWidth > n.clientWidth && size >= 12; size--) n.style.fontSize = size + 'px';
    n.style.whiteSpace = '';
  }
}
addEventListener('resize', fitNames);

let invited = '';
const inviteUrl = code => location.origin + location.pathname + '#' + code;
function drawInvite(code) {
  if (invited === code) return;
  invited = code;
  // Let the address wrap after a dot or slash, not in the middle of a word.
  $('addr').replaceChildren(...(location.host + location.pathname).replace(/\/$/, '').split(/(?<=[./])/).flatMap(part => [part, el('wbr')]));
  const qr = qrcode(0, 'M');
  qr.addData(inviteUrl(code)); qr.make();
  $('qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 12, scalable: true });
}

// A titled section list for the Rules screen.
function ruleWriter() {
  const out = [];
  return {
    out,
    title: text => out.push(el('h2', text)),
    para: text => out.push(el('p', text)),
    points: rows => { const ul = el('ul'); ul.append(...rows.filter(Boolean).map(([name, text]) => { const li = el('li'); li.append(el('b', name + ': '), text); return li; })); out.push(ul); },
    worth: (name, value) => { const row = el('div', null, 'worth'); row.append(el('span', name), el('b', value)); out.push(row); },
  };
}

// The parts of the screen every game shares. Returns false when there's nothing more to draw.
function drawShell(s, { title, undo, rules = true, sheet = false }) {
  const host = s.host === s.me, lobby = s.phase === 'lobby', over = s.phase === 'over';
  if (!host || over) editing = false;
  $('home').hidden = $('history').hidden = true; $('table').hidden = false; $('bar').hidden = false;
  $('lobby').hidden = !lobby || editing; $('game').hidden = lobby || editing;
  $('addForm').hidden = $('editHint').hidden = $('done').hidden = !editing;
  $('edit').hidden = !host || editing || over;
  $('undo').hidden = editing || !undo;
  $('openRules').hidden = editing || !rules; $('openSheet').hidden = editing || !sheet;
  $('title').textContent = editing ? 'Players' : lobby ? 'New game' : title;
  $('leave').hidden = editing;
  $('gameCode').hidden = lobby || editing;
  $('gameCode').lastElementChild.textContent = s.code;
  $('endButtons').hidden = !over;
  $('again').hidden = !host;
  const kept = over && isKept(s.gameId);
  $('save').disabled = kept; $('save').textContent = kept ? 'Saved ✓' : 'Save scores';
  fitNames();
  if (lobby) {
    $('code').textContent = s.code;
    drawInvite(s.code);
    $('start').hidden = !host; $('lobbyWait').hidden = host; $('openSetup').hidden = !host;
    $('setupLine').textContent = APP.describe(s.opts);
    $('start').disabled = s.players.length < APP.least;
  }
  return !lobby && !editing;
}

// ---- Score sheets ----
// A grid with a column for each player or team. Totals sit right under the names, the leader's total is
// gold, and your own column is shaded all the way down.
function sheetGrid(corner, heads, rows) {
  const table = $('sheetTable');
  const line = (label, cells, cls) => {
    const tr = el('tr', null, cls); tr.append(el('th', label));
    cells.forEach((c, i) => { const td = el('td', null, `${heads[i].me ? 'me ' : ''}${c.mark || ''}`), v = el('span', c.text, 'v'); td.append(v); if (c.sub) td.append(el('small', c.sub)); tr.append(td); });
    return tr;
  };
  const names = el('tr', null, 'names'); names.append(el('th', corner));
  for (const h of heads) { const th = el('th', null, h.me ? 'me' : ''); th.append(el('span', h.name)); names.append(th); }
  table.className = heads.length > 6 ? 'grid tight' : 'grid';
  table.style.setProperty('--total', heads.length > 6 ? '13px' : heads.length > 4 ? '17px' : '20px');
  table.replaceChildren(names, line('Total', heads.map(h => ({ text: h.total, mark: h.lead ? 'lead' : '' })), 'total'), ...rows.map(r => {
    if (!r.cells) { const tr = el('tr', null, 'section'), th = el('th', r.label); th.colSpan = heads.length + 1; tr.append(th); return tr; }
    return line(r.label, r.cells, r.cls);
  }));
  // Names stay level if each word fits, a little smaller if they must, and only turn sideways as a last resort.
  const spans = [...names.querySelectorAll('span')];
  for (let size = 15; size >= 11; size--) { table.style.setProperty('--name', size + 'px'); if (spans.every(x => x.scrollWidth <= x.parentElement.clientWidth - 3)) return; }
  table.classList.add('side');
}
addEventListener('resize', () => { if ($('sheet')?.open) drawSheet(); });
// Cards above the grid, for games where a ranking says more than a table.
function sheetCards(items, title) {
  let ul = $('sheetCards');
  if (!ul) { ul = el('ul', null, 'ladder'); ul.id = 'sheetCards'; $('sheetTable').before(ul); }
  ul.replaceChildren(...items);
  if (title && !$('sheetHead')) { const h = el('h2', title); h.id = 'sheetHead'; $('sheetTable').before(h); }
}

const myName = () => { const n = $('name').value.trim(); if (n) store.set(APP.key + '-name', n); return n; };
$('joinForm').onsubmit = e => {
  e.preventDefault();
  const name = myName(), code = $('joinCode').value.trim().toUpperCase();
  if (!name) return showError('Enter your name first.');
  if (!/^[A-Z]{4}$/.test(code)) return showError('Enter the 4-letter code from the host.');
  // Typing the name and code you already had puts you back in your own seat.
  const last = lastSeat();
  const mine = last && last.code === code && last.name.toLowerCase() === name.toLowerCase();
  joinGame(code, mine ? { type: 'resume', token: last.token } : { type: 'join', name }, name);
};
$('createForm').onsubmit = e => {
  e.preventDefault();
  const name = myName();
  if (!name) return showError('Enter your name first.');
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear saved games
  hostGame(Game.create(name));
};
$('rejoin').onclick = () => { const last = lastSeat(); if (last) joinGame(last.code, { type: 'resume', token: last.token }, last.name); };
$('reconnect').onclick = () => {
  if (room) openHostPeer();
  else if (joining) { setStatus('Connecting…'); dial(); }
};
$('openHistory').onclick = () => { drawHistory(); $('home').hidden = true; $('history').hidden = false; scrollTo(0, 0); };
$('closeHistory').onclick = () => home();
$('resume').onclick = () => hostGame(savedGame());
async function shareInvite() {
  const url = seat ? inviteUrl(seat.code) : location.origin + location.pathname;
  const text = [APP.invite, '1. Get on the same Wi-Fi as the host.', '2. Open the link below.',
    seat ? `3. Type your name and tap Join game. The code is ${seat.code}.` : '3. Type your name and the 4-letter code from the host, then tap Join game.',
    '4. If your phone asks about local network access, tap Allow.',
    '5. ' + APP.lastStep].join('\n');
  try {
    if (navigator.share) await navigator.share({ title: APP.name, text, url });
    else { await navigator.clipboard.writeText(text + '\n' + url); $('help').close(); showError('Joining steps copied. Paste them in a message.'); }
  } catch (e) { if (e.name !== 'AbortError') { $('help').close(); showError('Send people this link: ' + url); } }
}
$('share').onclick = $('shareSteps').onclick = shareInvite;
$('start').onclick = () => act('start');
$('again').onclick = () => act('again');
$('save').onclick = () => { remember(state, room, true); render(); if (!isKept(state.gameId)) showError("This browser wouldn't save it. Private browsing can block saving."); };
$('addForm').onsubmit = e => {
  e.preventDefault();
  if (!$('addName').value.trim()) return showError('Enter their name first.');
  if (act('add', { name: $('addName').value })) $('addName').value = '';
};
$('edit').onclick = () => { editing = true; render(); scrollTo(0, 0); };
$('done').onclick = () => { editing = false; render(); scrollTo(0, 0); };
$('players').onclick = e => {
  const { move, up, enter } = e.target.dataset;
  if (enter) { APP.enterFor(enter); return; }
  if (move) {
    act('move', { id: move, up: !!up });
    // The list was redrawn, so keep keyboard focus on the same arrow.
    [...$('players').querySelectorAll('.move')].find(b => b.dataset.move === move && b.dataset.up === up)?.focus({ preventScroll: true });
    return;
  }
  const id = e.target.dataset.remove;
  if (!id) return;
  clearTimeout(removeTimer);
  // Once the game has started, removing someone loses their score, so ask for a second tap.
  if (state.phase === 'lobby' || removing === id) { removing = null; act('remove', { id }); return; }
  removing = id; render();
  removeTimer = setTimeout(() => { removing = null; render(); }, 3000);
};
for (const b of document.querySelectorAll('.openHelp')) b.onclick = () => { $('help').showModal(); $('help').scrollTop = 0; };
let leaveTap = 0;
$('leave').onclick = () => {
  // The host leaving pauses the game for everyone, so ask for a second tap.
  if (room && state.phase !== 'lobby' && state.phase !== 'over' && Date.now() - leaveTap > 3500) {
    leaveTap = Date.now();
    return showError('Tap ✕ again to leave. The game pauses for everyone until you resume.');
  }
  leaveTap = 0; $('err').hidden = true;
  const code = seat.code;
  history.replaceState(null, '', location.pathname); home(code);
};

// Every full-screen panel closes with its own ✕.
for (const d of document.querySelectorAll('dialog')) d.querySelector('.bar button').onclick = () => d.close();
const openPanel = id => { if (!$(id).open) $(id).showModal(); $(id).scrollTop = 0; };

// Outline the selected button only for people using a keyboard, not after a tap.
const tapping = on => document.documentElement.classList.toggle('tapping', on);
document.addEventListener('pointerdown', () => tapping(true), true);
document.addEventListener('keydown', () => tapping(false), true);

let lock = null;
async function keepAwake() { try { lock = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('click', () => { if (seat && (!lock || lock.released)) keepAwake(); });
// Phones drop the connection when locked, so check it on return.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (room) checkHost(); else if (joining && !link?.open) dial();
  if (seat) keepAwake();
});

function openFromLink() {
  const code = location.hash.slice(1).toUpperCase(), saved = savedGame(code);
  if (seat && seat.code === code) return;
  if (!/^[A-Z]{4}$/.test(code)) return home();
  const token = store.get(APP.key + '-' + code);
  if (saved) hostGame(saved);
  else if (token) { home(code); joinGame(code, { type: 'resume', token }); }
  else home(code);
}
// Call once the game's own code has loaded.
function boot() {
  $('name').value = store.get(APP.key + '-name') || '';
  addEventListener('hashchange', openFromLink);
  openFromLink();
}
