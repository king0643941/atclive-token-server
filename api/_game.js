// ATCLIVE mini games (Greedy, Teen Patti). Played only with free game chips.
// Game chips are given free every day. They cannot be bought, and they never turn into coins or income.
// Not a route (file name starts with _): used by coins.js (app) and admin.js (dashboard).

const SHOW_SEC = 12;           // seconds the result stays on screen after betting closes
const BETS = [100, 500, 1000, 10000, 100000];
const FREQ = { high: 3, mid: 2, low: 1 };

const DEFAULTS = {
  daily: 1000,
  greedy: {
    on: true, roundSec: 30, level: 'mid', next: -1, center: '',
    items: [
      { name: 'Meat', icon: '🥩', mult: 45, on: true, freq: 'low' },
      { name: 'Chicken', icon: '🍗', mult: 25, on: true, freq: 'low' },
      { name: 'Hotdog', icon: '🌭', mult: 15, on: true, freq: 'mid' },
      { name: 'Corn', icon: '🌽', mult: 10, on: true, freq: 'mid' },
      { name: 'Tomato', icon: '🍅', mult: 5, on: true, freq: 'high' },
      { name: 'Pepper', icon: '🫑', mult: 5, on: true, freq: 'high' },
      { name: 'Lettuce', icon: '🥬', mult: 5, on: true, freq: 'high' },
      { name: 'Onion', icon: '🧅', mult: 3, on: true, freq: 'high' },
    ],
  },
  teenpatti: {
    on: true, roundSec: 30, level: 'mid', next: -1, mult: 2.9, cardBack: '',
    seats: [
      { name: 'A', icon: '', freq: 'mid' },
      { name: 'B', icon: '', freq: 'mid' },
      { name: 'C', icon: '', freq: 'mid' },
    ],
  },
};
const GAMES = ['greedy', 'teenpatti'];

function dayKey() {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
}
function weekKey() {
  const d = new Date(Date.now() + 6 * 3600 * 1000);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}
function num(v, def) { return typeof v === 'number' && isFinite(v) ? v : def; }
// Firebase turns {0:..,1:..} into an array: always give the app a plain {index: amount} object
function toObj(v) {
  const out = {};
  if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x === 'number' && x > 0) out[i] = x; });
  else if (v && typeof v === 'object') Object.keys(v).forEach((k) => { if (typeof v[k] === 'number' && v[k] > 0) out[k] = v[k]; });
  return out;
}

// biggest winners of a finished round (shown to everyone)
async function roundWinners(db, game, rid, result, cfg) {
  const all = (await db.ref('game_rounds/' + game + '/' + rid + '/bets').once('value')).val() || {};
  const mult = game === 'greedy' ? cfg.items[result.win].mult : cfg.mult;
  const list = [];
  Object.keys(all).forEach((u) => {
    const stake = num(toObj(all[u])[result.win], 0);
    if (stake > 0) list.push({ uid: u, win: Math.floor(stake * mult) });
  });
  list.sort((a, b) => b.win - a.win);
  return Promise.all(list.slice(0, 3).map(async (x) => ({ name: await userName(db, x.uid), win: x.win })));
}

// clean config: always complete, always safe
function cleanConfig(game, raw) {
  const def = DEFAULTS[game];
  const c = raw && typeof raw === 'object' ? raw : {};
  const out = {
    on: c.on !== false,
    roundSec: Math.min(120, Math.max(10, Math.round(num(c.roundSec, def.roundSec)))),
    level: ['low', 'mid', 'high'].indexOf(c.level) >= 0 ? c.level : def.level,
    next: Number.isInteger(c.next) ? c.next : -1,
  };
  if (game === 'greedy') {
    out.center = typeof c.center === 'string' ? c.center.slice(0, 300) : '';
    const items = Array.isArray(c.items) ? c.items : [];
    out.items = def.items.map((d, i) => {
      const it = items[i] && typeof items[i] === 'object' ? items[i] : {};
      return {
        name: typeof it.name === 'string' && it.name.trim() ? it.name.trim().slice(0, 20) : d.name,
        icon: typeof it.icon === 'string' && it.icon.trim() ? it.icon.trim().slice(0, 300) : d.icon,
        mult: Math.min(1000, Math.max(1.1, num(it.mult, d.mult))),
        on: it.on !== false,
        freq: FREQ[it.freq] ? it.freq : d.freq,
      };
    });
    if (out.next >= out.items.length) out.next = -1;
  } else {
    out.mult = Math.min(10, Math.max(1.1, num(c.mult, def.mult)));
    out.cardBack = typeof c.cardBack === 'string' ? c.cardBack.slice(0, 300) : '';
    const seats = Array.isArray(c.seats) ? c.seats : [];
    out.seats = def.seats.map((d, i) => {
      const s = seats[i] && typeof seats[i] === 'object' ? seats[i] : {};
      return {
        name: d.name,
        icon: typeof s.icon === 'string' ? s.icon.trim().slice(0, 300) : '',
        freq: FREQ[s.freq] ? s.freq : d.freq,
      };
    });
    if (out.next >= 3) out.next = -1;
  }
  return out;
}

async function getConfig(db, game) {
  return cleanConfig(game, (await db.ref('game_config/' + game).once('value')).val());
}
async function getDaily(db) {
  const v = (await db.ref('game_config/daily').once('value')).val();
  return typeof v === 'number' && v >= 0 ? v : DEFAULTS.daily;
}

function timing(cfg) {
  const cycle = cfg.roundSec + SHOW_SEC;
  const now = Date.now() / 1000;
  const rid = Math.floor(now / cycle);
  const t = now - rid * cycle;
  const betting = t < cfg.roundSec;
  return { rid, betting, remaining: Math.max(0, Math.ceil(betting ? cfg.roundSec - t : cycle - t)), cycle };
}

// ---------- Teen Patti cards ----------
const VALUES = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['S', 'H', 'C', 'D']; // spades > hearts > clubs > diamonds
function deal9() {
  const deck = [];
  for (let v = 0; v < 13; v++) for (let s = 0; s < 4; s++) deck.push({ v, s });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return [deck.slice(0, 3), deck.slice(3, 6), deck.slice(6, 9)];
}
const HAND_NAMES = ['High Card', 'Pair', 'Sequence', 'Colour', 'Pure Sequence', 'Trail'];
function handRank(cards) {
  const vs = cards.map((c) => c.v).sort((a, b) => b - a);
  const flush = cards[0].s === cards[1].s && cards[1].s === cards[2].s;
  let seq = vs[0] - vs[1] === 1 && vs[1] - vs[2] === 1;
  let seqTop = vs[0];
  if (!seq && vs[0] === 12 && vs[1] === 1 && vs[2] === 0) { seq = true; seqTop = 1.5; } // A-2-3
  let cat, keys;
  if (vs[0] === vs[1] && vs[1] === vs[2]) { cat = 5; keys = [vs[0]]; }
  else if (seq && flush) { cat = 4; keys = [seqTop]; }
  else if (flush) { cat = 3; keys = vs; }
  else if (seq) { cat = 2; keys = [seqTop]; }
  else if (vs[0] === vs[1] || vs[1] === vs[2]) {
    const pair = vs[1]; const kick = vs[0] === vs[1] ? vs[2] : vs[0];
    cat = 1; keys = [pair, kick];
  } else { cat = 0; keys = vs; }
  // suit of the highest card breaks a full tie (lower index = stronger suit)
  const top = cards.slice().sort((a, b) => b.v - a.v || a.s - b.s)[0];
  return { cat, keys, suit: 3 - top.s };
}
function compareHands(a, b) {
  if (a.cat !== b.cat) return a.cat - b.cat;
  for (let i = 0; i < Math.max(a.keys.length, b.keys.length); i++) {
    const d = (a.keys[i] || 0) - (b.keys[i] || 0);
    if (d) return d;
  }
  return a.suit - b.suit;
}
function cardText(c) { return { v: VALUES[c.v], s: SUITS[c.s] }; }

// ---------- choosing the result ----------
function weightedPick(cands, weightOf) {
  const total = cands.reduce((s, i) => s + weightOf(i), 0);
  let r = Math.random() * total;
  for (const i of cands) { r -= weightOf(i); if (r <= 0) return i; }
  return cands[cands.length - 1];
}
function pickWinner(cands, weightOf, payoutOf, level) {
  if (cands.length === 1) return cands[0];
  const r = Math.random();
  if (level === 'low' && r < 0.6) {
    const min = Math.min(...cands.map(payoutOf));
    return weightedPick(cands.filter((i) => payoutOf(i) === min), weightOf);
  }
  if (level === 'mid' && r < 0.3) {
    const min = Math.min(...cands.map(payoutOf));
    return weightedPick(cands.filter((i) => payoutOf(i) === min), weightOf);
  }
  if (level === 'high' && r < 0.3) {
    const max = Math.max(...cands.map(payoutOf));
    return weightedPick(cands.filter((i) => payoutOf(i) === max), weightOf);
  }
  return weightedPick(cands, weightOf);
}

async function getResult(db, admin, game, rid, cfg) {
  const ref = db.ref('game_rounds/' + game + '/' + rid + '/result');
  const have = (await ref.once('value')).val();
  if (have) return have;
  const totals = (await db.ref('game_rounds/' + game + '/' + rid + '/totals').once('value')).val() || {};
  // one-round choice from the master dashboard
  let forced = -1;
  if (cfg.next >= 0) {
    const tx = await db.ref('game_config/' + game + '/next').transaction((cur) => (Number.isInteger(cur) && cur >= 0 ? -1 : undefined));
    if (tx.committed) forced = cfg.next;
  }
  let result;
  if (game === 'greedy') {
    const items = cfg.items;
    let cands = items.map((_, i) => i).filter((i) => items[i].on);
    if (!cands.length) cands = items.map((_, i) => i);
    const w = forced >= 0 ? forced : pickWinner(cands, (i) => FREQ[items[i].freq],
      (i) => num(totals[i], 0) * items[i].mult, cfg.level);
    result = { win: w, forced: forced >= 0 };
  } else {
    const seats = [0, 1, 2];
    const w = forced >= 0 ? forced : pickWinner(seats, (i) => FREQ[cfg.seats[i].freq],
      (i) => num(totals[i], 0) * cfg.mult, cfg.level);
    const hands = deal9().map((h) => ({ h, r: handRank(h) })).sort((a, b) => compareHands(b.r, a.r));
    const others = [0, 1, 2].filter((i) => i !== w);
    if (Math.random() < 0.5) others.reverse();
    const bySeat = [];
    bySeat[w] = hands[0]; bySeat[others[0]] = hands[1]; bySeat[others[1]] = hands[2];
    result = {
      win: w, forced: forced >= 0,
      hands: bySeat.map((x) => x.h.map(cardText)),
      names: bySeat.map((x) => HAND_NAMES[x.r.cat]),
    };
  }
  result.ts = Date.now();
  const tx = await ref.transaction((cur) => cur || result);
  const final = tx.snapshot.val();
  if (tx.committed && final && final.ts === result.ts) {
    await db.ref('game_recent/' + game).transaction((cur) => {
      const list = Array.isArray(cur) ? cur : [];
      list.push(final.win);
      return list.slice(-10);
    });
    if (final.forced) {
      await db.ref('game_log').push({ game, rid, win: final.win, ts: admin.database.ServerValue.TIMESTAMP });
    }
  }
  return final;
}

// free daily chips
async function chipsOf(db, uid) {
  const daily = await getDaily(db);
  const today = dayKey();
  const tx = await db.ref('game_chips/' + uid).transaction((cur) => {
    const c = cur && typeof cur === 'object' ? cur : {};
    if (c.day === today) return undefined;
    return { chips: num(c.chips, 0) + daily, day: today };
  });
  const v = tx.snapshot.val() || {};
  return num(v.chips, 0);
}

async function settle(db, admin, uid, game, rid, cfg) {
  const base = 'game_rounds/' + game + '/' + rid;
  const bets = (await db.ref(base + '/bets/' + uid).once('value')).val();
  await db.ref('game_users/' + uid + '/pending/' + game).remove();
  if (!bets) return 0;
  const result = await getResult(db, admin, game, rid, cfg);
  if (!result) return 0;
  const paid = await db.ref(base + '/paid/' + uid).transaction((cur) => (cur ? undefined : true));
  if (!paid.committed) return 0;
  const stake = num(toObj(bets)[result.win], 0);
  const mult = game === 'greedy' ? cfg.items[result.win].mult : cfg.mult;
  const win = Math.floor(stake * mult);
  const bo = toObj(bets);
  const spent = Object.keys(bo).reduce((s, k) => s + num(bo[k], 0), 0);
  const day = dayKey();
  await db.ref('game_stats/' + day + '/' + game).transaction((cur) => {
    const c = cur || {};
    return { bets: num(c.bets, 0) + spent, wins: num(c.wins, 0) + win, plays: num(c.plays, 0) + 1 };
  });
  if (win > 0) {
    await db.ref('game_chips/' + uid + '/chips').transaction((c) => num(c, 0) + win);
    await db.ref('game_top/' + weekKey() + '/' + uid).transaction((c) => num(c, 0) + win);
    await db.ref('game_users/' + uid + '/winDay').transaction((cur) => {
      const c = cur || {};
      return { day, amount: (c.day === day ? num(c.amount, 0) : 0) + win };
    });
    // big wins show on the Explore page broadcast
    try {
      const min = num((await db.ref('broadcast_config/gameMin').once('value')).val(), 5000);
      if (win >= min) {
        const sid = (await db.ref('wallets/' + uid + '/shortId').once('value')).val();
        await db.ref('broadcast').push({
          kind: 'game', uid, name: await userName(db, uid), shortId: sid ? String(sid) : '',
          text: 'Won in ' + (game === 'greedy' ? 'Greedy' : 'Teen Patti'), sub: 'x' + mult + ' win',
          amount: win, room: '', ts: admin.database.ServerValue.TIMESTAMP,
        });
      }
    } catch (e) {
      console.error('game broadcast failed', e);
    }
  }
  return win;
}

async function settlePending(db, admin, uid, game, cfg, current) {
  const pend = (await db.ref('game_users/' + uid + '/pending/' + game).once('value')).val();
  if (!Number.isInteger(pend)) return { win: 0, rid: -1 };
  if (pend === current.rid && current.betting) return { win: 0, rid: -1 };
  if (pend > current.rid) return { win: 0, rid: -1 };
  const win = await settle(db, admin, uid, game, pend, cfg);
  return { win, rid: pend };
}

async function userName(db, uid) {
  const n = (await db.ref('users/' + uid + '/name').once('value')).val();
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 30) : 'ATCLIVE User';
}

// ---------- game list (built-in games + games from other companies, opened by link) ----------
function cleanList(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  return arr.slice(0, 30).map((g) => {
    const x = g && typeof g === 'object' ? g : {};
    const url = typeof x.url === 'string' ? x.url.trim().slice(0, 500) : '';
    return {
      name: typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, 30) : 'Game',
      icon: typeof x.icon === 'string' ? x.icon.trim().slice(0, 300) : '',
      url: url.indexOf('https://') === 0 ? url : '',
      on: x.on !== false,
    };
  }).filter((g) => g.url);
}
async function getList(db) {
  return cleanList((await db.ref('game_config/list').once('value')).val());
}

// ---------- app actions (from coins.js, user already logged in) ----------
async function appAction(db, admin, uid, body) {
  if (body.action === 'game_list') {
    const [list, greedy, teenpatti] = await Promise.all([getList(db), getConfig(db, 'greedy'), getConfig(db, 'teenpatti')]);
    const games = [];
    if (greedy.on) games.push({ id: 'greedy', name: 'Greedy', icon: greedy.center || '🦁' });
    if (teenpatti.on) games.push({ id: 'teenpatti', name: 'Teen Patti', icon: teenpatti.cardBack || '🃏' });
    list.forEach((g) => { if (g.on) games.push({ id: 'link', name: g.name, icon: g.icon || '🎮', url: g.url }); });
    return { status: 200, json: { ok: true, games } };
  }
  const game = GAMES.indexOf(body.game) >= 0 ? body.game : 'greedy';
  const cfg = await getConfig(db, game);
  const cur = timing(cfg);

  if (body.action === 'game_state') {
    const settled = await settlePending(db, admin, uid, game, cfg, cur);
    const base = 'game_rounds/' + game + '/' + cur.rid;
    const [chips, totals, mine, recent, winDay] = await Promise.all([
      chipsOf(db, uid),
      db.ref(base + '/totals').once('value').then((s) => toObj(s.val())),
      db.ref(base + '/bets/' + uid).once('value').then((s) => toObj(s.val())),
      db.ref('game_recent/' + game).once('value').then((s) => s.val() || []),
      db.ref('game_users/' + uid + '/winDay').once('value').then((s) => s.val() || {}),
    ]);
    let result = null;
    if (!cur.betting) result = await getResult(db, admin, game, cur.rid, cfg);
    const pub = {
      on: cfg.on, roundSec: cfg.roundSec, rid: cur.rid, betting: cur.betting, remaining: cur.remaining,
      chips, totals, mine, recent: Array.isArray(recent) ? recent : [],
      winToday: winDay.day === dayKey() ? num(winDay.amount, 0) : 0,
      lastWin: settled.win, lastRid: settled.rid, bets: BETS,
    };
    if (result) {
      pub.result = { win: result.win, hands: result.hands || null, names: result.names || null };
      pub.winners = await roundWinners(db, game, cur.rid, result, cfg);
    }
    if (game === 'greedy') {
      pub.items = cfg.items.map((it) => ({ name: it.name, icon: it.icon, mult: it.mult }));
      pub.center = cfg.center;
    } else {
      pub.seats = cfg.seats.map((s) => ({ name: s.name, icon: s.icon }));
      pub.mult = cfg.mult; pub.cardBack = cfg.cardBack;
    }
    return { status: 200, json: Object.assign({ ok: true, game }, pub) };
  }

  if (body.action === 'game_bet') {
    if (!cfg.on) return { status: 400, json: { error: 'Game is closed now' } };
    if (!cur.betting || cur.remaining < 1) return { status: 400, json: { error: 'Wait for the next round' } };
    const amount = BETS.indexOf(body.amount) >= 0 ? body.amount : 0;
    const max = game === 'greedy' ? cfg.items.length : 3;
    const idx = Number.isInteger(body.idx) && body.idx >= 0 && body.idx < max ? body.idx : -1;
    if (!amount || idx < 0) return { status: 400, json: { error: 'Bad bet' } };
    if (Number.isInteger(body.rid) && body.rid !== cur.rid) return { status: 400, json: { error: 'Wait for the next round' } };
    await settlePending(db, admin, uid, game, cfg, cur);
    await chipsOf(db, uid);
    let ok = false;
    const tx = await db.ref('game_chips/' + uid + '/chips').transaction((c) => {
      const have = num(c, 0);
      if (have < amount) { ok = false; return undefined; }
      ok = true; return have - amount;
    });
    if (!tx.committed || !ok) return { status: 400, json: { error: 'Not enough chips' } };
    const base = 'game_rounds/' + game + '/' + cur.rid;
    await Promise.all([
      db.ref(base + '/bets/' + uid + '/' + idx).transaction((c) => num(c, 0) + amount),
      db.ref(base + '/totals/' + idx).transaction((c) => num(c, 0) + amount),
      db.ref('game_users/' + uid + '/pending/' + game).set(cur.rid),
      // all chips ever bet (makes the Game Level on the profile)
      db.ref('game_users/' + uid + '/played').transaction((c) => num(c, 0) + amount),
    ]);
    return { status: 200, json: { ok: true, chips: tx.snapshot.val() } };
  }

  if (body.action === 'game_top') {
    const all = (await db.ref('game_top/' + weekKey()).orderByValue().limitToLast(10).once('value')).val() || {};
    const ids = Object.keys(all).sort((a, b) => all[b] - all[a]);
    const list = await Promise.all(ids.map(async (u) => ({ name: await userName(db, u), win: all[u], me: u === uid })));
    return { status: 200, json: { ok: true, list } };
  }

  return { status: 400, json: { error: 'unknown game action' } };
}

// ---------- dashboard ----------
async function adminConfig(db) {
  const [greedy, teenpatti, daily, list] = await Promise.all([getConfig(db, 'greedy'), getConfig(db, 'teenpatti'), getDaily(db), getList(db)]);
  const day = dayKey();
  const stats = (await db.ref('game_stats/' + day).once('value')).val() || {};
  const topRaw = (await db.ref('game_top/' + weekKey()).orderByValue().limitToLast(10).once('value')).val() || {};
  const ids = Object.keys(topRaw).sort((a, b) => topRaw[b] - topRaw[a]);
  const top = await Promise.all(ids.map(async (u) => ({
    name: await userName(db, u),
    shortId: (await db.ref('wallets/' + u + '/shortId').once('value')).val() || '',
    win: topRaw[u],
  })));
  const logRaw = (await db.ref('game_log').limitToLast(10).once('value')).val() || {};
  const log = Object.keys(logRaw).reverse().map((k) => logRaw[k]);
  return { greedy, teenpatti, daily, list, stats, top, log, week: weekKey(), day };
}

async function adminSave(db, body) {
  if (Array.isArray(body.list)) {
    const list = cleanList(body.list);
    await db.ref('game_config/list').set(list);
    return { list };
  }
  if (body.daily !== undefined) {
    const d = parseInt(body.daily, 10);
    if (!(d >= 0 && d <= 10000000)) throw new Error('Daily chips must be 0 or more');
    await db.ref('game_config/daily').set(d);
  }
  if (GAMES.indexOf(body.game) >= 0 && body.config && typeof body.config === 'object') {
    const current = await getConfig(db, body.game);
    const merged = cleanConfig(body.game, Object.assign({}, current, body.config, { next: current.next }));
    await db.ref('game_config/' + body.game).set(merged);
    return merged;
  }
  return null;
}

// owner gives game chips to any user (chips are for games only, never coins or income)
async function adminGiveChips(db, uid, amount) {
  const n = parseInt(amount, 10);
  if (!(n >= 1 && n <= 100000000)) throw new Error('Enter 1 to 100,000,000 chips');
  await chipsOf(db, uid);
  const tx = await db.ref('game_chips/' + uid + '/chips').transaction((c) => num(c, 0) + n);
  return tx.snapshot.val();
}

async function adminNext(db, body) {
  if (GAMES.indexOf(body.game) < 0) throw new Error('Unknown game');
  const max = body.game === 'greedy' ? DEFAULTS.greedy.items.length : 3;
  const idx = parseInt(body.idx, 10);
  const v = idx >= 0 && idx < max ? idx : -1;
  await db.ref('game_config/' + body.game + '/next').set(v);
  return v;
}

module.exports = { appAction, adminConfig, adminSave, adminNext, adminGiveChips, DEFAULTS, handRank, compareHands, cleanConfig };
