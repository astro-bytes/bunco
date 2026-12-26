const VERSION = '10, Dec 25, 2026';   // set when publishing
// Rules, seating and scoring. This runs on the host's phone, which is the only copy of the game that counts.
const Game = (() => {
const MAX_PLAYERS = 40, ROUNDS = 6, GOAL = 21, BUNCO = 21, TRIPLE = 5;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const DEFAULTS = { sets: 2, scoring: 'table', pick: 'shuffle' };
const ROLLS = [0, 1, 2, TRIPLE, BUNCO];

class GameError extends Error {}
const need = (ok, msg) => { if (!ok) throw new GameError(msg); };
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const random = n => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const shuffled = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = random(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// Ghosts fill empty seats. Their partner rolls for them.
const isGhost = id => String(id).startsWith('ghost');
const tablesFor = count => Math.max(1, Math.ceil(count / 4));
// A table is two teams of two. Rolling goes around it, so the teams take turns.
const newTable = teams => ({ teams, scores: [0, 0], at: random(4), log: [], done: false, rolloff: null });
const seatOf = (table, i) => table.teams[i % 2][i >> 1];
const everyone = table => table.teams.flat();
const tableOf = (room, id) => room.tables.find(t => everyone(t).includes(id));
const rollerOf = table => seatOf(table, table.at);
const setOf = room => Math.floor((room.round - 1) / ROUNDS) + 1;
const targetOf = room => (room.round - 1) % ROUNDS + 1;
const lastRound = room => room.round >= room.opts.sets * ROUNDS;

function join(room, rawName, noPhone = false) {
  const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  need(name, 'Enter your name first.');
  const twin = room.players.find(p => same(p.name, name));
  // Someone whose phone lost its place, or who was playing without one, can get in by typing the same name.
  if (twin && !noPhone && (twin.noPhone || !twin.online) && twin.id !== room.host) { twin.noPhone = false; twin.token = newId(); return twin; }
  need(!twin || !noPhone, `${twin?.name} is already in the game. They can get back in on their own phone.`);
  need(!twin, `${twin?.name} is already playing. If that's you, close your other tab and try again. If not, pick another name.`);
  need(room.players.length < MAX_PLAYERS, 'This game is full.');
  need(room.phase !== 'over', 'This game is over. Join the next one.');
  const player = { id: newId(), token: newId(), name, online: true, noPhone, slot: null, wins: 0, losses: 0, buncos: 0, points: 0 };
  room.players.push(player);
  if (room.phase === 'lobby' && room.opts.pick === 'shuffle') player.slot = openSlot(room);
  // Between rounds, a latecomer is seated right away. Mid-round, they join at the next one.
  if (room.phase === 'between') reseat(room);
  return player;
}

function create(name) {
  const code = Array.from({ length: 4 }, () => LETTERS[random(LETTERS.length)]).join('');
  const room = {
    code, phase: 'lobby', opts: { ...DEFAULTS }, round: 0, tables: [], news: null, lastBunco: null, before: null,
    players: [], host: null, peerToken: newId(), gameId: newId(),
  };
  room.host = join(room, name).id;
  return room;
}

// ---- Seating ----
// Before the game, each player has a slot: table 1 is slots 0 and 1, table 2 is slots 2 and 3, and so on.
const inSlot = (room, slot) => room.players.filter(p => p.slot === slot);
function openSlot(room) {
  const slots = Array.from({ length: tablesFor(room.players.length) * 2 }, (_, i) => i);
  return slots.reduce((best, s) => inSlot(room, s).length < inSlot(room, best).length ? s : best);
}

// Seats people in the order given, best table first, with at most one ghost on a team.
function seat(ids) {
  const tables = tablesFor(ids.length), teams = tables * 2, ghosts = tables * 4 - ids.length, queue = [...ids];
  const pairs = Array.from({ length: teams }, (_, i) => i >= teams - ghosts ? [queue.shift(), `ghost${teams - i}`] : [queue.shift(), queue.shift()]);
  return Array.from({ length: tables }, (_, i) => newTable([pairs[i * 2], pairs[i * 2 + 1]]));
}

function firstSeats(room) {
  for (const p of room.players) if (p.slot == null || p.slot >= tablesFor(room.players.length) * 2 || inSlot(room, p.slot).indexOf(p) > 1) p.slot = null;
  for (const p of room.players) if (p.slot == null) p.slot = openSlot(room);
  const count = tablesFor(room.players.length) * 2, pairs = Array.from({ length: count }, (_, i) => inSlot(room, i).map(p => p.id));
  // Keep the teams people picked, unless that would leave a team with nobody real on it.
  if (pairs.some(pair => !pair.length)) return seat([...room.players].sort((a, b) => a.slot - b.slot).map(p => p.id));
  let ghosts = 0;
  for (const pair of pairs) while (pair.length < 2) pair.push(`ghost${++ghosts}`);
  return Array.from({ length: count / 2 }, (_, i) => newTable([pairs[i * 2], pairs[i * 2 + 1]]));
}

// Two pairs that arrive at a table swap partners, keeping two ghosts apart.
function mix([a, b], [c, d]) {
  let straight = random(2) === 0;
  const clash = (x, y) => isGhost(x) && isGhost(y);
  if (clash(a, c) || clash(b, d)) straight = false; else if (clash(a, d) || clash(b, c)) straight = true;
  return newTable(straight ? [[a, c], [b, d]] : [[a, d], [b, c]]);
}

const winnerOf = table => table.scores[0] === table.scores[1] ? table.rolloff : table.scores[0] > table.scores[1] ? 0 : 1;

// Head table: winners stay, losers go to the last table. Everyone else: winners move up one, losers stay.
function rotate(room) {
  const t = room.tables, won = t.map(x => x.teams[winnerOf(x)]), lost = t.map(x => x.teams[1 - winnerOf(x)]), end = t.length - 1;
  if (!end) return [mix(won[0], lost[0])];
  return t.map((_, i) => i === 0 ? mix(won[0], won[1]) : i === end ? mix(lost[end], lost[0]) : mix(lost[i], won[i + 1]));
}

// Used when people joined or left: keep the table order, and fit everyone in again.
function reseat(room) {
  const order = room.tables.flatMap(everyone).filter(id => room.players.some(p => p.id === id));
  room.tables = seat([...order, ...room.players.map(p => p.id).filter(id => !order.includes(id))]);
}
const seated = room => { const at = room.tables.flatMap(everyone).filter(id => !isGhost(id)); return at.length === room.players.length && room.players.every(p => at.includes(p.id)); };

// ---- Playing ----
const live = room => room.phase === 'play' || room.phase === 'bell';
const hostOnly = (room, me) => need(room.host === me.id, 'Only the host can do that.');

// Who may enter a roll: anyone at the table, or just the roller if everyone enters their own.
// If the roller has no working phone, anyone at the table can do it. The host can always help.
function mayEnter(room, me, table) {
  if (room.host === me.id) return true;
  if (!everyone(table).includes(me.id)) return false;
  const p = room.players.find(x => x.id === rollerOf(table));
  return room.opts.scoring === 'table' || !p || p.id === me.id || p.noPhone || !p.online;
}

function tally(room, table) {
  table.scores = [0, 0];
  for (const roll of table.log) table.scores[roll.team] += roll.points;
}

// The head table reaching the goal rings the bell. The other tables finish the roll they're on.
function checkBell(room) {
  const head = room.tables[0], hit = Math.max(...head.scores) >= GOAL;
  if (hit && room.phase === 'play') { room.phase = 'bell'; head.done = true; settle(room); }   // with one table, that's the round over
  else if (!hit && room.phase === 'bell') { room.phase = 'play'; for (const t of room.tables) Object.assign(t, { done: false, rolloff: null }); }
}

function settle(room) {
  if (room.phase !== 'bell' || !room.tables.every(t => t.done && winnerOf(t) != null)) return;
  room.before = JSON.stringify({ tables: room.tables, round: room.round, lastBunco: room.lastBunco, players: room.players.map(p => [p.id, p.wins, p.losses, p.buncos, p.points]) });
  for (const t of room.tables) t.teams.forEach((team, i) => {
    for (const id of team) { const p = room.players.find(x => x.id === id); if (p) p[i === winnerOf(t) ? 'wins' : 'losses']++; }
  });
  for (const t of room.tables) for (const roll of t.log) {
    const p = room.players.find(x => x.id === roll.who);
    if (p) { p.points += roll.points; if (roll.points === BUNCO) p.buncos++; }
  }
  if (lastRound(room)) { room.phase = 'over'; return; }
  room.tables = rotate(room);
  if (!seated(room)) reseat(room);
  room.round++;
  room.phase = 'between';
}

const actions = {
  setup(room, me, body) {
    hostOnly(room, me);
    need(room.phase === 'lobby', "The setup can't change once the game starts.");
    need(Number.isInteger(body.sets) && body.sets >= 1 && body.sets <= 6, 'Pick 1 to 6 sets.');
    room.opts = { sets: body.sets, scoring: body.scoring === 'each' ? 'each' : 'table', pick: ['self', 'host', 'shuffle'].includes(body.pick) ? body.pick : 'shuffle' };
    if (room.opts.pick === 'shuffle') for (const p of room.players) if (p.slot == null) p.slot = openSlot(room);
  },
  slot(room, me, body) {
    const p = room.players.find(x => x.id === (body.id || me.id)), slot = body.slot;
    need(room.phase === 'lobby', 'Seats are set by the game now.');
    need(p && Number.isInteger(slot) && slot >= 0 && slot < tablesFor(room.players.length) * 2, 'Pick a seat.');
    if (room.host !== me.id) need(p.id === me.id && room.opts.pick === 'self', 'Ask the host to move you.');
    need(p.slot === slot || inSlot(room, slot).length < 2, 'That team is full.');
    p.slot = slot;
  },
  shuffle(room, me) {
    hostOnly(room, me);
    need(room.phase === 'lobby', 'You can only shuffle before the game starts.');
    for (const p of room.players) p.slot = null;
    for (const p of shuffled(room.players)) p.slot = openSlot(room);
  },
  // Mid-game, the host can trade two seats.
  swap(room, me, body) {
    hostOnly(room, me);
    need(live(room) || room.phase === 'between', 'Seats are set by the game now.');
    const spots = room.tables.flatMap(t => t.teams.flatMap(team => team.map((id, i) => ({ team, i, id })))), a = spots.find(s => s.id === body.a), b = spots.find(s => s.id === body.b);
    need(a && b && a !== b, 'Pick two people to swap.');
    a.team[a.i] = b.id; b.team[b.i] = a.id;
  },
  start(room, me) {
    hostOnly(room, me);
    need(room.phase === 'lobby', 'The game has already started.');
    need(room.players.length >= 3, 'You need at least three players.');
    room.tables = firstSeats(room);
    room.round = 1; room.phase = 'between';
  },
  begin(room, me) {
    hostOnly(room, me);
    need(room.phase === 'between', 'The round has already started.');
    if (!seated(room)) reseat(room);
    room.before = null; room.news = null; room.phase = 'play';
  },
  roll(room, me, body) {
    const table = room.tables[body.table];
    need(live(room) && table && !table.done, 'This round is over.');
    need(mayEnter(room, me, table), "It isn't your roll.");
    need(body.n === table.log.length, 'That roll was already entered.');
    need(ROLLS.includes(body.points), 'Pick what you rolled.');
    const who = rollerOf(table), team = table.at % 2;
    table.log.push({ who, team, points: body.points, at: table.at });
    table.scores[team] += body.points;
    if (body.points === BUNCO) { room.news = { id: newId(), who, table: body.table }; if (!isGhost(who)) room.lastBunco = who; }
    // Keep rolling as long as you score.
    if (!body.points) table.at = (table.at + 1) % 4;
    if (body.table === 0) checkBell(room);
  },
  turn(room, me, body) {
    const table = room.tables[body.table], at = table ? [0, 1, 2, 3].find(i => seatOf(table, i) === body.id) : undefined;
    need(live(room) && at != null && !table.done, "They aren't at that table.");
    need(room.host === me.id || everyone(table).includes(me.id), 'Ask someone at that table.');
    table.at = at;
  },
  undo(room, me, body) {
    if (room.phase === 'between' || room.phase === 'over') {
      hostOnly(room, me);
      need(room.before, 'There is nothing to undo.');
      const { players, ...rest } = JSON.parse(room.before);
      Object.assign(room, rest, { phase: 'bell', before: null });
      for (const [id, wins, losses, buncos, points] of players) { const p = room.players.find(x => x.id === id); if (p) Object.assign(p, { wins, losses, buncos, points }); }
      for (const t of room.tables.slice(1)) t.done = false;
      if (room.tables.length === 1) checkOnlyTable(room);
      return;
    }
    const table = room.tables[body.table];
    need(live(room) && table && table.log.length, 'There is nothing to undo.');
    need(room.host === me.id || everyone(table).includes(me.id), 'Ask someone at that table.');
    table.at = table.log.pop().at;
    if (body.table !== 0) table.done = false;
    table.rolloff = null;
    tally(room, table);
    if (body.table === 0) checkBell(room);
  },
  done(room, me, body) {
    const table = room.tables[body.table];
    need(room.phase === 'bell' && table, 'Keep rolling until the bell.');
    need(room.host === me.id || everyone(table).includes(me.id), 'Ask someone at that table.');
    if (table.scores[0] === table.scores[1]) { need(body.winner === 0 || body.winner === 1, 'It\'s a tie. Have a roll-off, then pick who won.'); table.rolloff = body.winner; }
    table.done = true;
    settle(room);
  },
  // Doesn't wait for tables that haven't said they're done. Ties are settled by a coin flip.
  finish(room, me) {
    hostOnly(room, me);
    need(room.phase === 'bell', 'Wait for the bell.');
    for (const t of room.tables) { t.done = true; if (winnerOf(t) == null) t.rolloff = random(2); }
    settle(room);
  },
  add(room, me, body) { hostOnly(room, me); join(room, body.name, true); },
  remove(room, me, body) {
    hostOnly(room, me);
    need(body.id !== me.id && room.players.some(p => p.id === body.id), "You can't remove that player.");
    room.players = room.players.filter(p => p.id !== body.id);
    if (room.lastBunco === body.id) room.lastBunco = null;
    if (room.phase === 'between') return reseat(room);
    // Mid-round, a ghost takes over their seat.
    for (const t of room.tables) for (const team of t.teams) team.forEach((id, i) => { if (id === body.id) team[i] = 'ghost-' + newId().slice(0, 6); });
  },
  again(room, me) {
    hostOnly(room, me);
    need(room.phase === 'over', 'The game is still going.');
    for (const p of room.players) Object.assign(p, { wins: 0, losses: 0, buncos: 0, points: 0 });
    Object.assign(room, { gameId: newId(), phase: 'lobby', round: 0, tables: [], news: null, lastBunco: null, before: null });
    if (room.opts.pick === 'shuffle') for (const p of room.players) if (p.slot == null) p.slot = openSlot(room);
  },
};
// With one table, the bell ends the round by itself, so undoing it takes back the roll that rang it.
function checkOnlyTable(room) {
  const t = room.tables[0];
  t.done = false; t.at = t.log.pop().at; tally(room, t); room.phase = 'play';
}

function view(room, me) {
  const over = room.phase === 'over', rank = (a, b) => b.wins - a.wins || b.buncos - a.buncos, best = [...room.players].sort(rank)[0];
  const now = id => { let points = 0, buncos = 0; if (live(room)) for (const t of room.tables) for (const r of t.log) if (r.who === id) { points += r.points; if (r.points === BUNCO) buncos++; } return { points, buncos }; };
  return {
    gameId: room.gameId, code: room.code, phase: room.phase, opts: room.opts, me: me.id, host: room.host, news: room.news, lastBunco: room.lastBunco,
    round: room.round, set: room.round ? setOf(room) : 0, target: room.round ? targetOf(room) : 0, canUndo: !!room.before, slots: tablesFor(room.players.length) * 2,
    progress: room.round ? `set ${setOf(room)}, round ${targetOf(room)}` : '', seated: tableOf(room, me.id) ? room.tables.indexOf(tableOf(room, me.id)) : null,
    tables: over ? [] : room.tables.map(t => ({ teams: t.teams, scores: t.scores, roller: rollerOf(t), rolls: t.log.length, done: t.done, last: t.log.at(-1) || null, mine: mayEnter(room, me, t) })),
    players: room.players.map(p => { const n = now(p.id); return {
      id: p.id, name: p.name, online: p.online, noPhone: !!p.noPhone, slot: p.slot, wins: p.wins, losses: p.losses, buncos: p.buncos + n.buncos, points: p.points + n.points,
      score: p.wins, won: over && rank(p, best) === 0,
    }; }),
  };
}

function act(room, me, name, body) {
  need(Object.hasOwn(actions, name), 'Unknown action.');
  actions[name](room, me, body || {});
}

return { create, join, act, view, isGhost, ROUNDS, GOAL, BUNCO, TRIPLE, GameError };
})();
