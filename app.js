// Bunco's own screens. The connections and common screens are in core.js, and the rules are in game.js.
"use strict";
const NUMBERS = ['', 'ones', 'twos', 'threes', 'fours', 'fives', 'sixes'];
const SCORING = { table: 'Any phone at the table can tap in the rolls.', each: 'The buttons only show on the phone of whoever is rolling.' };
const APP = {
  key: 'bunco', name: 'Bunco', least: 3, ordered: false,
  invite: 'Join our game of Bunco!',
  lastStep: 'Your phone will show your table and partner.',
  describe: o => `${plural(o.sets, 'set')} of 6 rounds. ${o.scoring === 'each' ? 'Everyone enters their own rolls' : 'One phone per table enters the rolls'}.`,
  enterFor: n => { watching = Number(n); drawOther(); openPanel('other'); },
};

let moving = null;       // the player the host has picked up to move or swap
let watching = null;     // the table the host has open
let rang = '', cheered = null, sound = null, cheerTimer;

const live = s => s.phase === 'play' || s.phase === 'bell';
const person = (s, id) => s.players.find(p => p.id === id);
const called = (s, id) => Game.isGhost(id) ? 'Ghost' : nameOf(s, person(s, id));
const pairName = (s, team) => [...team].sort((a, b) => (b === s.me) - (a === s.me) || Game.isGhost(a) - Game.isGhost(b)).map(id => called(s, id)).join(' and ');
const tableName = i => i === 0 ? 'Head table' : `Table ${i + 1}`;
const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
function face(n) {
  const die = el('span', null, 'die');
  for (const spot of PIPS[n]) { const pip = el('i'); pip.style.gridArea = `${Math.ceil(spot / 3)} / ${(spot - 1) % 3 + 1}`; die.append(pip); }
  return die;
}

// ---- One table: scores, who's rolling and the buttons ----
function drawTable(box, s, n) {
  const t = s.tables[n], mine = s.seated === n, us = mine && t.teams[1].includes(s.me) ? 1 : 0, them = 1 - us, out = [];
  const stats = el('div', null, 'stats'), side = (i, label) => { const d = el('div', null, 'side'); d.append(el('span', label), el('b', t.scores[i])); return d; };
  const names = i => pairName(s, t.teams[i]);
  const goal = el('div'); goal.id = box.id === 'myTable' ? 'target' : ''; goal.append(face(s.target)); goal.setAttribute('aria-label', `Roll ${NUMBERS[s.target]}`); goal.setAttribute('role', 'img');
  if (!goal.id) goal.replaceChildren(el('b', NUMBERS[s.target]));
  stats.append(side(us, mine ? 'Us' : names(us)), goal, side(them, mine ? 'Them' : names(them)));
  out.push(stats);

  const roller = person(s, t.roller), ghost = Game.isGhost(t.roller), partner = ghost ? t.teams.find(x => x.includes(t.roller)).find(id => id !== t.roller) : null;
  const line = el('p'); line.id = box.id === 'myTable' ? 'rolling' : ''; line.setAttribute('role', 'status');
  if (s.phase === 'bell') { line.className = 'alert'; line.textContent = t.done ? n === 0 ? 'The head table rang the bell!' : 'This table is done.' : 'The bell rang! Finish this roll.'; }
  else line.textContent = ghost ? `${partner === s.me ? 'You roll' : `${called(s, partner)} rolls`} for the ghost` : t.roller === s.me ? 'Your roll!' : `${roller.name} is rolling`;
  if (!line.id) { line.style.textAlign = 'center'; line.style.margin = '8px 0'; line.style.fontWeight = '700'; }
  out.push(line);

  if (!t.done && t.mine) {
    const pad = el('div', null, 'rolls'), num = NUMBERS[s.target].replace(/s$/, '').replace('sixe', 'six');
    const add = (points, big, small, cls) => {
      const b = el('button', big, cls); b.type = 'button'; b.append(el('small', small));
      b.onclick = () => act('roll', { table: n, n: t.rolls, points });
      b.setAttribute('aria-label', points === 0 ? 'Scored nothing' : `${small}, ${points} points`);
      pad.append(b);
    };
    add(0, '0', 'Pass dice'); add(1, '1', `One ${num}`); add(2, '2', `Two ${NUMBERS[s.target]}`); add(Game.TRIPLE, '5', '3 alike');
    add(Game.BUNCO, 'BUNCO!', `three ${NUMBERS[s.target]}, 21`, 'bunco gold');
    out.push(pad);
  } else if (!t.done && live(s)) out.push(el('p', ghost ? '' : `${roller.name} enters this roll.`));

  if (s.phase === 'bell' && !t.done && (mine || s.host === s.me)) {
    const finish = el('div', null, 'finish');
    if (t.scores[0] === t.scores[1]) {
      finish.append(el('p', "It's a tie! Each team rolls once more. Who won?"));
      const row = el('div', null, 'row');
      for (const i of [us, them]) { const b = el('button', names(i), 'gold'); b.onclick = () => act('done', { table: n, winner: i }); row.append(b); }
      finish.append(row);
    } else { const b = el('button', mine ? 'Our table is done' : 'This table is done', 'gold'); b.onclick = () => act('done', { table: n }); finish.append(b); }
    out.push(finish);
  }
  const at = [...box.querySelectorAll('button')].indexOf(document.activeElement);
  box.replaceChildren(...out);
  if (at >= 0) box.querySelectorAll('button')[at]?.focus({ preventScroll: true });
}

function drawOther() {
  $('otherTitle').textContent = tableName(watching);
  drawTable($('otherTable'), state, watching);
  $('otherUndo').disabled = !state.tables[watching].rolls;
}
$('otherUndo').onclick = () => act('undo', { table: watching });

// ---- The list of tables ----
function drawPlayers(s) {
  const host = s.host === s.me, lobby = s.phase === 'lobby', out = [], sorting = lobby || editing;
  const everyoneSeated = new Set(s.tables.flatMap(t => t.teams.flat()));
  if (moving && (!host || !sorting || (!Game.isGhost(moving) && !person(s, moving)))) moving = null;
  $('listTitle').textContent = sorting ? `Players (${s.players.length})` : s.phase === 'over' ? 'Final standings' : 'Tables';
  $('tally').textContent = s.phase === 'bell' ? `${s.tables.filter(t => t.done).length} of ${s.tables.length} done` : '';
  $('players').className = '';
  if (moving) {
    const box = el('li', null, 'tab'), p = person(s, moving);
    box.append(el('div', lobby ? `Where should ${p.id === s.me ? 'you' : p.name} sit?` : `Who should ${p ? p.id === s.me ? 'you' : p.name : 'the ghost'} swap with?`));
    if (p && p.id !== s.me) { const b = el('button', removing === p.id ? 'Tap again to remove' : 'Remove from game', 'wide'); b.style.marginTop = '6px'; b.dataset.remove = p.id; box.append(b); }
    out.push(box);
  }
  const chip = id => {
    const p = person(s, id), note = !p ? '' : p.id === s.host ? 'Host' : !p.online ? 'Offline' : p.noPhone ? 'No phone' : '';
    if (!host) { const d = el('div', called(s, id) + (note ? ` (${note.toLowerCase()})` : ''), 'plain'); d.dataset.face = id; return d; }
    const b = el('button', null, 'person'); b.dataset.face = id; b.append(el('span', called(s, id)), el('span', note));
    b.dataset.person = id; b.setAttribute('aria-pressed', moving === id);
    return b;
  };
  if (lobby) {
    for (let n = 0; n < s.slots / 2; n++) {
      const box = el('li', null, 'tab'), top = el('div', null, 'top'), duo = el('div', null, 'duo'), mine = person(s, s.me).slot;
      if (mine != null && mine >> 1 === n) box.classList.add('mine');
      top.append(el('b', tableName(n))); box.append(top, duo);
      for (const slot of [n * 2, n * 2 + 1]) {
        const col = el('div'), list = s.players.filter(p => p.slot === slot);
        col.append(...list.map(p => chip(p.id)));
        if (list.length < 2 && moving && !list.some(p => p.id === moving)) { const b = el('button', 'Move here', 'gold wide'); b.dataset.slot = slot; b.dataset.who = moving; col.append(b); }
        else if (list.length < 2 && !moving && s.opts.pick === 'self' && mine !== slot) { const b = el('button', 'Sit here', 'gold wide'); b.dataset.slot = slot; b.setAttribute('aria-label', `Sit at ${tableName(n)}, team ${slot % 2 + 1}`); col.append(b); }
        else if (!list.length) col.append(el('div', 'Open', 'plain'));
        duo.append(col);
      }
      out.push(box);
    }
  } else if (s.phase === 'over') {
    const box = el('li', null, 'tab'), table = el('table');
    table.id = 'standings';
    const head = el('tr'); head.append(...['', 'Wins', 'Buncos'].map(x => el('th', x))); table.append(head);
    for (const p of [...s.players].sort((a, b) => b.wins - a.wins || b.buncos - a.buncos)) { const tr = el('tr'); tr.append(el('th', nameOf(s, p)), el('td', p.wins), el('td', p.buncos)); table.append(tr); }
    box.append(table); out.push(box);
  } else s.tables.forEach((t, n) => {
    const box = el('li', null, `tab${s.seated === n ? ' mine' : ''}`), top = el('div', null, 'top');
    top.append(el('b', tableName(n) + (s.seated === n ? ' (yours)' : '')));
    if (!editing && host && live(s) && s.seated !== n) { const b = el('button', 'Score'); b.dataset.enter = n; b.setAttribute('aria-label', `Enter rolls for ${tableName(n)}`); top.append(b); }
    else if (s.phase === 'bell' && !editing) top.append(el('span', t.done ? 'Done' : 'Finishing'));
    box.append(top);
    if (editing) { const duo = el('div', null, 'duo'); for (const team of t.teams) { const col = el('div'); col.append(...team.map(chip)); duo.append(col); } box.append(duo); }
    else t.teams.forEach((team, i) => {
      const row = el('div', null, `pair${live(s) && t.scores[i] > t.scores[1 - i] ? ' lead' : ''}`);
      const pair = el('span', pairName(s, team)); pair.dataset.face = team.join(); row.append(pair);
      if (live(s)) row.append(el('b', t.scores[i]));
      box.append(row);
    });
    out.push(box);
  });
  const loose = lobby ? s.players.filter(p => p.slot == null || p.slot >= s.slots) : s.phase === 'over' ? [] : s.players.filter(p => !everyoneSeated.has(p.id));
  if (loose.length) { const box = el('li', null, 'tab'); box.append(el('b', lobby ? 'No seat yet' : 'In next round'), ...loose.map(p => chip(p.id))); out.push(box); }
  $('players').replaceChildren(...out);
}

// core.js handles taps on names it knows about; these are the ones only this game has.
const commonTaps = $('players').onclick;
$('players').onclick = e => {
  const b = e.target.closest('button'), d = b?.dataset;
  if (!d) return;
  if (d.person) {
    if (moving && moving !== d.person && state.phase !== 'lobby') { const a = moving; moving = null; act('swap', { a, b: d.person }); }
    else moving = moving === d.person ? null : d.person;
    removing = null; render();
  } else if (d.slot) { const id = d.who; moving = null; act('slot', { id, slot: Number(d.slot) }); render(); }
  else if (d.remove && removing !== d.remove) { removing = d.remove; render(); }
  else if (d.remove) { removing = null; moving = null; act('remove', { id: d.remove }); }
  else commonTaps(e);
};
$('shuffle').onclick = () => act('shuffle');

// ---- Between rounds and at the end ----
function drawSeat(s) {
  if (s.seated == null) { $('seatTitle').textContent = "You're in"; $('seatText').textContent = 'The next round has a seat for you.'; return; }
  const t = s.tables[s.seated], i = t.teams[0].includes(s.me) ? 0 : 1, partner = t.teams[i].find(id => id !== s.me);
  $('seatTitle').textContent = tableName(s.seated);
  $('seatText').textContent = `${Game.isGhost(partner) ? 'Your partner is a ghost, so you roll for them too.' : `Your partner is ${called(s, partner)}.`} You play ${t.teams[1 - i].map(id => called(s, id).replace('Ghost', 'a ghost')).join(' and ')}.`;
}

function drawAwards(s) {
  const top = (key, low) => { const best = Math[low ? 'min' : 'max'](...s.players.map(p => p[key])); return best || low ? [s.players.filter(p => p[key] === best), best] : [[], 0]; };
  const row = (label, people) => { const d = el('div', null, 'award'); d.append(el('span', label), el('b', people.length ? list(people.map(p => nameOf(s, p))) : 'Nobody')); return d; };
  const winners = s.players.filter(p => p.won), [buncos, count] = top('buncos'), [losses, lost] = top('losses'), [points, most] = top('points');
  $('awards').replaceChildren(row(`Winner, ${plural(winners[0].wins, 'win')}`, winners), row(count ? `Most Buncos, ${count}` : 'Most Buncos', buncos), row(`Most points, ${most}`, points), row(`Most losses, ${lost}`, losses),
    row('Last Bunco', s.lastBunco && person(s, s.lastBunco) ? [person(s, s.lastBunco)] : []));
}
$('begin').onclick = () => act('begin');
let finishTap = 0;
$('finish').onclick = () => {
  if (Date.now() - finishTap > 3500) { finishTap = Date.now(); return showError("Tap again to finish now. Any ties are settled by a coin flip."); }
  finishTap = 0; $('err').hidden = true; act('finish');
};
$('undo').onclick = () => act('undo', live(state) ? { table: state.seated } : {});

// ---- Sound. A browser only allows it once someone has tapped the page. ----
document.addEventListener('pointerdown', () => { try { sound = sound || new AudioContext(); sound.resume(); } catch {} });
function chime(notes, length) {
  if (!sound || sound.state !== 'running') return;
  for (const [at, pitch] of notes) {
    const tone = sound.createOscillator(), level = sound.createGain(), when = sound.currentTime + at;
    tone.frequency.value = pitch; tone.type = 'triangle';
    level.gain.setValueAtTime(0.35, when); level.gain.exponentialRampToValueAtTime(0.001, when + length);
    tone.connect(level).connect(sound.destination); tone.start(when); tone.stop(when + length);
  }
}
function react(s) {
  // The bell, once per round.
  const key = `${s.gameId}/${s.round}`, ended = s.phase === 'bell' || (s.phase !== 'play' && rang && rang !== key && rang.startsWith('open:'));
  if (s.phase === 'play') rang = 'open:' + key;
  else if (ended && rang.startsWith('open:')) { rang = key; navigator.vibrate?.([300, 120, 300, 120, 300]); chime([[0, 1318], [0.35, 1318], [0.7, 1318], [1.05, 1318]], 0.9); }
  // Someone, somewhere, rolled a Bunco.
  if (s.news && s.news.id !== cheered) {
    if (cheered !== null) {
      const { who, table } = s.news, at = table === 0 ? 'the head table' : tableName(table);
      showError(who === s.me ? 'BUNCO! You rolled it!' : `BUNCO! ${Game.isGhost(who) ? 'A ghost' : person(s, who)?.name || 'Someone'} at ${at}!`);
      clearTimeout(cheerTimer); cheerTimer = setTimeout(() => chime([[0, 523], [0.12, 659], [0.24, 784], [0.36, 1046]], 0.35), 50);
    }
    cheered = s.news.id;
  } else if (!s.news) cheered = '';
}

function render() {
  const s = state;
  if (!s) return;
  const host = s.host === s.me, over = s.phase === 'over';
  if (!host || over) editing = false;
  react(s);
  drawPlayers(s);
  if ($('rules').open) drawRules();
  if ($('sheet').open) drawSheet();
  if ($('other').open) { if (live(s) && s.tables[watching]) drawOther(); else $('other').close(); }
  $('shuffle').hidden = !(host && s.phase === 'lobby');
  const mine = live(s) && s.seated != null, undo = live(s) ? mine && s.tables[s.seated].rolls > 0 : host && s.canUndo;
  if (!drawShell(s, { title: over || !s.target ? 'Bunco night' : NUMBERS[s.target][0].toUpperCase() + NUMBERS[s.target].slice(1), sub: over || !s.target ? '' : `Set ${s.set}`, undo, sheet: s.round > 0 })) return;
  $('openSheet').textContent = 'Standings';
  $('awards').hidden = !over; if (over) drawAwards(s);
  const between = s.phase === 'between' || (live(s) && s.seated == null);
  $('seatCard').hidden = !between; if (between) drawSeat(s);
  $('begin').hidden = !(host && s.phase === 'between'); $('beginWait').hidden = !(!host && s.phase === 'between');
  $('begin').textContent = `Start round: roll ${NUMBERS[s.target]}`;
  $('myTable').hidden = !mine; if (mine) drawTable($('myTable'), s, s.seated);
  $('finish').hidden = !(host && s.phase === 'bell');
}

// ---- Standings, rules and setup ----
function drawSheet() {
  const s = state, better = (a, b) => b.wins - a.wins || b.buncos - a.buncos, ps = [...s.players].sort((a, b) => better(a, b) || b.points - a.points);
  $('sheetTitle').textContent = 'Standings'; $('sheetTable').hidden = true;
  sheetCards(ps.map(p => {
    // People who are level share a place, the same way winners are picked.
    const place = ps.findIndex(x => !better(x, p)) + 1, li = el('li', null, `${place === 1 && ps[0].wins ? 'lead ' : ''}${p.id === s.me ? 'me' : ''}`), top = el('div', null, 'top');
    top.append(el('span', place, 'rank'), el('b', nameOf(s, p)), el('span', plural(p.wins, 'win'), 'pts'));
    li.append(top, el('div', `${p.losses} ${p.losses === 1 ? 'loss' : 'losses'}, ${plural(p.buncos, 'Bunco')}, ${plural(p.points, 'point')}`, 'sub under'));
    return li;
  }));
}
$('openSheet').onclick = () => { openPanel('sheet'); drawSheet(); };   // open first, so names can be measured

function drawRules() {
  const s = state, r = ruleWriter(), tables = s.tables.length || s.slots / 2, ghosts = tables * 4 - s.players.length;
  r.title('Scoring');
  r.para('Roll three dice. Round 1 is ones, round 2 is twos, up to sixes.');
  r.worth('Each die that matches', '1'); r.worth('Three that match: Bunco!', '21'); r.worth('Any other three of a kind', '5'); r.worth('Nothing', 'pass the dice');
  r.title('The round');
  r.points([
    ['Keep rolling', 'for as long as you score.'],
    ['The bell', tables > 1 ? 'rings when a team at the head table reaches 21. Other tables finish the roll they\'re on, and the higher score wins.' : 'rings when a team reaches 21.'],
    tables > 1 && ['Past 21', 'other tables keep scoring until the bell.'],
    tables > 1 && ['Ties', 'each team rolls once more. The higher score wins.'],
  ]);
  if (tables > 1) { r.title('Moving'); r.points([['Head table', 'winners stay, and losers go to the last table.'], ['Other tables', 'winners move up one, and losers stay.']]); }
  r.para('Everyone gets a new partner each round.');
  if (ghosts > 0) { r.title('Ghosts'); r.para('A ghost fills an empty seat. Their partner rolls for them.'); }
  r.title('This game');
  r.points([['Length', `${plural(s.opts.sets, 'set')}, ${s.opts.sets * Game.ROUNDS} rounds.`], ['Entering rolls', SCORING[s.opts.scoring]], ['Winner', 'most rounds won. Ties go to whoever has more Buncos.']]);
  $('rulesBody').replaceChildren(...r.out);
}
$('openRules').onclick = () => { drawRules(); openPanel('rules'); };

const aboutScoring = () => { $('scoringAbout').textContent = SCORING[$('scoring').value]; };
$('scoring').onchange = aboutScoring;
$('openSetup').onclick = () => { const o = state.opts; $('sets').value = o.sets; $('scoring').value = o.scoring; $('pickBy').value = o.pick; aboutScoring(); openPanel('setup'); };
$('setupForm').onsubmit = e => { e.preventDefault(); if (act('setup', { sets: Number($('sets').value), scoring: $('scoring').value, pick: $('pickBy').value })) $('setup').close(); };

boot();
