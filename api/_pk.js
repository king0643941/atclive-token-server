// PK battle between two video hosts. Gifts sent to a host during a PK add to that host's side.
// Not a route (file name starts with _): used by coins.js (app) and admin.js (dashboard).

const COUNTDOWN_MS = 3000;   // 3-2-1 before the PK starts
const RESULT_MS = 12000;     // result stays this long after the PK ends
const INVITE_MS = 30000;     // an invite is valid this long

function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
function okId(u) { return typeof u === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(u); }

async function config(db) {
  const c = (await db.ref('pk_config').once('value')).val() || {};
  return {
    on: c.on !== false,
    minutes: Math.min(30, Math.max(1, Math.round(num(c.minutes, 5)))),
  };
}

async function nameOf(db, uid) {
  const n = (await db.ref('users/' + uid + '/name').once('value')).val();
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 30) : 'ATCLIVE User';
}

async function isVideoLive(db, uid) {
  const h = (await db.ref('live_hosts/' + uid).once('value')).val();
  return !!(h && h.type !== 'audio');
}

async function currentMatch(db, uid) {
  const id = (await db.ref('pk_now/' + uid).once('value')).val();
  if (typeof id !== 'string') return null;
  const m = (await db.ref('pk_matches/' + id).once('value')).val();
  if (!m) {
    await db.ref('pk_now/' + uid).remove();
    return null;
  }
  m.id = id;
  return m;
}

// finish the match when its time is up; clear it after the result was shown
async function settleMatch(db, m) {
  const now = Date.now();
  if (!m.done && now >= m.endAt) {
    const a = num(m.scoreA, 0), b = num(m.scoreB, 0);
    const winner = a > b ? 'a' : b > a ? 'b' : 'draw';
    await db.ref('pk_matches/' + m.id).update({ done: true, winner });
    m.done = true; m.winner = winner;
  }
  if (m.done && now >= m.endAt + RESULT_MS) {
    await Promise.all([
      db.ref('pk_now/' + m.a).transaction((c) => (c === m.id ? null : undefined)),
      db.ref('pk_now/' + m.b).transaction((c) => (c === m.id ? null : undefined)),
    ]);
    return null;
  }
  return m;
}

// hosts that are really in a PK now (old finished matches are cleared here)
async function busyMap(db) {
  const raw = (await db.ref('pk_now').once('value')).val() || {};
  const out = {};
  for (const u of Object.keys(raw)) {
    let m = await currentMatch(db, u);
    if (m) m = await settleMatch(db, m);
    if (m) out[u] = true;
  }
  return out;
}

async function topOf(db, id, side) {
  const all = (await db.ref('pk_matches/' + id + '/gifters/' + side).once('value')).val() || {};
  const ids = Object.keys(all).sort((x, y) => all[y] - all[x]).slice(0, 3);
  return Promise.all(ids.map((u) => nameOf(db, u)));
}

async function publicMatch(db, m, me) {
  if (!m) return null;
  const [nameA, nameB, topA, topB] = await Promise.all([
    nameOf(db, m.a), nameOf(db, m.b), topOf(db, m.id, 'a'), topOf(db, m.id, 'b'),
  ]);
  const now = Date.now();
  return {
    id: m.id, a: m.a, b: m.b, nameA, nameB,
    scoreA: num(m.scoreA, 0), scoreB: num(m.scoreB, 0),
    startIn: Math.max(0, Math.ceil((m.startAt - now) / 1000)),
    left: Math.max(0, Math.ceil((m.endAt - now) / 1000)),
    done: !!m.done, winner: m.winner || '',
    topA, topB,
    mySide: me === m.a ? 'a' : me === m.b ? 'b' : '',
  };
}

// called from the gift action in coins.js
async function addGift(db, hostId, fromUid, amount) {
  const m = await currentMatch(db, hostId);
  if (!m || m.done) return;
  const now = Date.now();
  if (now < m.startAt || now >= m.endAt) return;
  const side = hostId === m.a ? 'a' : hostId === m.b ? 'b' : '';
  if (!side) return;
  await Promise.all([
    db.ref('pk_matches/' + m.id + '/score' + side.toUpperCase()).transaction((c) => num(c, 0) + amount),
    db.ref('pk_matches/' + m.id + '/gifters/' + side + '/' + fromUid).transaction((c) => num(c, 0) + amount),
  ]);
}

async function appAction(db, admin, uid, body) {
  const cfg = await config(db);

  // host or viewer: the PK state of a live room (host also gets a waiting invite)
  if (body.action === 'pk_poll') {
    const roomHost = okId(body.hostId) ? body.hostId : uid;
    let m = await currentMatch(db, roomHost);
    if (m) m = await settleMatch(db, m);
    const out = { ok: true, on: cfg.on, match: await publicMatch(db, m, uid) };
    if (roomHost === uid) {
      const inv = (await db.ref('pk_invites/' + uid).once('value')).val();
      if (inv && Date.now() - num(inv.ts, 0) < INVITE_MS && !m) {
        out.invite = { from: inv.from, name: await nameOf(db, inv.from), minutes: num(inv.minutes, cfg.minutes) };
      }
    }
    return { status: 200, json: out };
  }

  // live video hosts I can invite
  if (body.action === 'pk_hosts') {
    if (!cfg.on) return { status: 400, json: { error: 'PK is off now' } };
    const all = (await db.ref('live_hosts').once('value')).val() || {};
    const busy = await busyMap(db);
    const ids = Object.keys(all).filter((u) => u !== uid && all[u] && all[u].type !== 'audio' && !busy[u]).slice(0, 50);
    const list = await Promise.all(ids.map(async (u) => ({
      uid: u,
      name: typeof all[u].name === 'string' && all[u].name ? all[u].name.slice(0, 30) : await nameOf(db, u),
      shortId: (await db.ref('wallets/' + u + '/shortId').once('value')).val() || '',
    })));
    return { status: 200, json: { ok: true, list } };
  }

  if (body.action === 'pk_invite') {
    if (!cfg.on) return { status: 400, json: { error: 'PK is off now' } };
    if (!(await isVideoLive(db, uid))) return { status: 400, json: { error: 'Go video live first' } };
    { let mine = await currentMatch(db, uid); if (mine) mine = await settleMatch(db, mine); if (mine) return { status: 400, json: { error: 'You are already in a PK' } }; }
    let target = okId(body.toHostId) ? body.toHostId : '';
    if (body.random) {
      const all = (await db.ref('live_hosts').once('value')).val() || {};
      const busy = await busyMap(db);
      const free = Object.keys(all).filter((u) => u !== uid && all[u] && all[u].type !== 'audio' && !busy[u]);
      if (!free.length) return { status: 404, json: { error: 'No free host right now. Try again soon.' } };
      target = free[Math.floor(Math.random() * free.length)];
    }
    if (!target || target === uid) return { status: 400, json: { error: 'Pick a host' } };
    if (!(await isVideoLive(db, target))) return { status: 400, json: { error: 'That host is not live' } };
    { let tm = await currentMatch(db, target); if (tm) tm = await settleMatch(db, tm); if (tm) return { status: 400, json: { error: 'That host is in a PK' } }; }
    const minutes = [5, 10].indexOf(parseInt(body.minutes, 10)) >= 0 ? parseInt(body.minutes, 10) : cfg.minutes;
    await db.ref('pk_invites/' + target).set({ from: uid, minutes, ts: admin.database.ServerValue.TIMESTAMP });
    return { status: 200, json: { ok: true, name: await nameOf(db, target) } };
  }

  if (body.action === 'pk_answer') {
    const inv = (await db.ref('pk_invites/' + uid).once('value')).val();
    await db.ref('pk_invites/' + uid).remove();
    if (!inv || Date.now() - num(inv.ts, 0) >= INVITE_MS) return { status: 400, json: { error: 'The invite has ended' } };
    if (!body.accept) {
      await db.ref('pk_declined/' + inv.from).set({ by: uid, ts: admin.database.ServerValue.TIMESTAMP });
      return { status: 200, json: { ok: true } };
    }
    const from = inv.from;
    if (!(await isVideoLive(db, from)) || !(await isVideoLive(db, uid))) return { status: 400, json: { error: 'The other host is not live' } };
    for (const who of [from, uid]) {
      let x = await currentMatch(db, who);
      if (x) x = await settleMatch(db, x);
      if (x) return { status: 400, json: { error: 'Already in a PK' } };
    }
    const now = Date.now();
    const ref = db.ref('pk_matches').push();
    const m = { a: from, b: uid, scoreA: 0, scoreB: 0, startAt: now + COUNTDOWN_MS, endAt: now + COUNTDOWN_MS + num(inv.minutes, cfg.minutes) * 60000, ts: now };
    await ref.set(m);
    await Promise.all([db.ref('pk_now/' + from).set(ref.key), db.ref('pk_now/' + uid).set(ref.key)]);
    return { status: 200, json: { ok: true } };
  }

  // a host leaves the PK early (or goes offline): the other host wins
  if (body.action === 'pk_quit') {
    const m = await currentMatch(db, uid);
    if (m && !m.done) {
      const winner = uid === m.a ? 'b' : 'a';
      await db.ref('pk_matches/' + m.id).update({ done: true, winner, endAt: Date.now(), quit: uid });
    }
    return { status: 200, json: { ok: true } };
  }

  // either host ends the PK now: the side with more gifts wins
  if (body.action === 'pk_stop') {
    const m = await currentMatch(db, uid);
    if (m && !m.done) {
      const a = num(m.scoreA, 0), b = num(m.scoreB, 0);
      await db.ref('pk_matches/' + m.id).update({ done: true, winner: a > b ? 'a' : b > a ? 'b' : 'draw', endAt: Date.now(), stoppedBy: uid });
    }
    return { status: 200, json: { ok: true } };
  }

  // the host who invited: was it declined?
  if (body.action === 'pk_declined') {
    const d = (await db.ref('pk_declined/' + uid).once('value')).val();
    if (d) await db.ref('pk_declined/' + uid).remove();
    return { status: 200, json: { ok: true, declined: !!d } };
  }

  return { status: 400, json: { error: 'unknown pk action' } };
}

// ---------- dashboard ----------
async function adminConfig(db) {
  const cfg = await config(db);
  const raw = (await db.ref('pk_matches').limitToLast(20).once('value')).val() || {};
  const ids = Object.keys(raw).reverse();
  const history = await Promise.all(ids.map(async (k) => {
    const m = raw[k];
    return {
      nameA: await nameOf(db, m.a), nameB: await nameOf(db, m.b),
      scoreA: num(m.scoreA, 0), scoreB: num(m.scoreB, 0),
      winner: m.winner || (m.done ? 'draw' : 'live'), ts: m.ts || 0,
    };
  }));
  return { ok: true, config: cfg, history };
}

async function adminSave(db, body) {
  const minutes = parseInt(body.minutes, 10);
  if (!(minutes >= 1 && minutes <= 30)) throw new Error('PK time must be 1 to 30 minutes');
  await db.ref('pk_config').set({ on: body.on !== false, minutes });
  return config(db);
}

module.exports = { appAction, addGift, adminConfig, adminSave };
