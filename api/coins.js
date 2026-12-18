const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(
      JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
    ),
    databaseURL:
      process.env.FIREBASE_DB_URL ||
      'https://atclive-a97a3-default-rtdb.asia-southeast1.firebasedatabase.app',
  });
}
const db = admin.database();

const GIFTS = [
  { label: '❤️ Heart', price: 10 },
  { label: '🌹 Rose', price: 20 },
  { label: '⭐ Star', price: 50 },
  { label: '🎁 Gift Box', price: 100 },
  { label: '👑 Crown', price: 200 },
];

async function getUid(idToken) {
  if (!idToken || typeof idToken !== 'string') return null;
  try {
    const decoded = await admin.auth().verifyIdToken(idToken);
    return decoded.uid;
  } catch (e) {
    return null;
  }
}

async function ensureWallet(uid) {
  const ref = db.ref('wallets/' + uid);
  const snap = await ref.once('value');
  const wallet = snap.val() || {};
  if (wallet.shortId) {
    return { shortId: wallet.shortId, coins: wallet.coins || 0, earned: wallet.earned || 0 };
  }
  const counter = await db
    .ref('counters/shortId')
    .transaction((c) => (c || 10000) + 1);
  const newId = String(counter.snapshot.val());
  const res = await ref.child('shortId').transaction((cur) => cur || newId);
  const finalId = res.snapshot.val();
  if (finalId === newId) {
    await db.ref('shortIds/' + newId).set(uid);
  }
  if (wallet.coins === undefined) {
    await ref.child('coins').transaction((c) => c || 0);
  }
  const again = (await ref.once('value')).val() || {};
  return { shortId: again.shortId, coins: again.coins || 0, earned: again.earned || 0 };
}

// Take `amount` coins from a wallet. Returns true only if really taken.
async function takeCoins(uid, amount) {
  let taken = false;
  const tx = await db.ref('wallets/' + uid + '/coins').transaction((cur) => {
    taken = false;
    if (cur === null) return 0; // not known yet, forces a retry with real value
    if (typeof cur !== 'number' || cur < amount) return; // abort
    taken = true;
    return cur - amount;
  });
  return tx.committed && taken;
}

async function addCoins(uid, amount) {
  await db
    .ref('wallets/' + uid + '/coins')
    .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
}

function cleanName(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return (s || 'Guest').slice(0, 30);
}

// ---------- agency + hosting ----------
//
// agencies/<code>          = { owner: uid, name, ts }     code = 20001, 20002 ...
// agencyOf/<uid>           = code                          (the agency this user runs)
// hosts/<uid>              = { agency: code | 'owner', type: 'video'|'audio'|'both', ts }
// agency_hosts/<code>/<uid> = true
// host_requests/<code>/<uid> = { name, shortId, type, ts }
// host_pending/<uid>       = code                          (request waiting)

// month key in Bangladesh time (UTC+6), same as the app: "2026-11"
function monthKey() {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 7);
}

function cleanType(value) {
  return value === 'audio' ? 'audio' : value === 'both' ? 'both' : 'video';
}

function isAdmin(body) {
  const key = process.env.ADMIN_KEY;
  return !!key && typeof body.adminKey === 'string' && body.adminKey === key;
}

async function uidFromShortId(shortId) {
  const id = String(shortId || '').trim();
  if (!/^\d{3,12}$/.test(id)) return null;
  return (await db.ref('shortIds/' + id).once('value')).val() || null;
}

async function userName(uid) {
  const v = (await db.ref('users/' + uid + '/name').once('value')).val();
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, 30) : 'ATCLIVE User';
}

async function hostingStatus(uid) {
  const [host, agencyCode, pending] = await Promise.all([
    db.ref('hosts/' + uid).once('value'),
    db.ref('agencyOf/' + uid).once('value'),
    db.ref('host_pending/' + uid).once('value'),
  ]);
  const h = host.val();
  return {
    isHost: !!h,
    hostType: h ? (h.type || 'both') : '',
    hostAgency: h && h.agency ? String(h.agency) : '',
    agencyCode: agencyCode.val() ? String(agencyCode.val()) : '',
    pendingAgency: pending.val() ? String(pending.val()) : '',
  };
}

async function makeHost(hostUid, code, type) {
  await db.ref('hosts/' + hostUid).set({
    agency: code,
    type: type || 'both',
    ts: admin.database.ServerValue.TIMESTAMP,
  });
  if (code !== 'owner') {
    await db.ref('agency_hosts/' + code + '/' + hostUid).set(true);
  }
}

async function removeHost(hostUid) {
  const h = (await db.ref('hosts/' + hostUid).once('value')).val();
  if (h && h.agency && h.agency !== 'owner') {
    await db.ref('agency_hosts/' + h.agency + '/' + hostUid).remove();
  }
  await db.ref('hosts/' + hostUid).remove();
}

async function myAgencyCode(uid) {
  const code = (await db.ref('agencyOf/' + uid).once('value')).val();
  return code ? String(code) : null;
}

// ---------- bans + devices ----------
//
// bans/<uid>                  = { id: true, live: true }
// device_bans/<deviceId>      = true
// user_devices/<uid>/<dev>    = last time seen
// device_users/<dev>/<uid>    = last time seen
// user_meta/<uid>             = { firstSeen, lastSeen, lastDevice }

function cleanDevice(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{4,64}$/.test(s) ? s : '';
}

async function banState(uid) {
  const [bans, meta] = await Promise.all([
    db.ref('bans/' + uid).once('value'),
    db.ref('user_meta/' + uid).once('value'),
  ]);
  const b = bans.val() || {};
  const m = meta.val() || {};
  let deviceBan = false;
  if (m.lastDevice) {
    deviceBan = (await db.ref('device_bans/' + m.lastDevice).once('value')).val() === true;
  }
  return { idBanned: b.id === true, liveBanned: b.live === true, deviceBanned: deviceBan };
}

// ---------- live control ----------
//
// live_config = { audio: true|false, video: true|false }   (missing = on)
// live_perms/<uid> = true      (may go video live without being a host)

function cfgSnapVal(snap) {
  return snap.val() || {};
}

// user level: total coins sent in gifts (wallets/<uid>/spent)
const LEVELS = [0, 10000, 50000, 200000, 500000, 1000000, 2000000, 5000000, 10000000, 20000000];
function levelOf(spent) {
  let lv = 1;
  for (let i = 0; i < LEVELS.length; i++) if (spent >= LEVELS[i]) lv = i + 1;
  return lv;
}

// ---------- gifts (owner edits them on the dashboard Gifts page) ----------
// gift_config/<id> = { name, emoji, price, icon, anim, on, order }
let GIFT_CACHE = null;
let GIFT_AT = 0;
function giftNum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
async function giftList() {
  if (GIFT_CACHE && Date.now() - GIFT_AT < 15000) return GIFT_CACHE;
  const raw = (await db.ref('gift_config').once('value')).val();
  let list;
  if (raw && typeof raw === 'object' && Object.keys(raw).length) {
    list = Object.keys(raw).map((id) => Object.assign({ id }, raw[id]))
      .filter((g) => g && typeof g.name === 'string' && giftNum(g.price) > 0);
  } else {
    list = GIFTS.map((g, i) => ({
      id: 'g' + i, name: g.label.split(' ').slice(1).join(' '), emoji: g.label.split(' ')[0],
      price: g.price, icon: '', anim: '', on: true, order: i,
    }));
  }
  list.sort((a, b) => giftNum(a.order) - giftNum(b.order) || giftNum(a.price) - giftNum(b.price));
  GIFT_CACHE = list;
  GIFT_AT = Date.now();
  return list;
}
function giftLabel(g) { return (g.emoji ? g.emoji + ' ' : '') + g.name; }

async function liveAccess(uid) {
  const [cfgSnap, permSnap, hostSnap, banSnap, spentSnap] = await Promise.all([
    db.ref('live_config').once('value'),
    db.ref('live_perms/' + uid).once('value'),
    db.ref('hosts/' + uid).once('value'),
    db.ref('bans/' + uid + '/live').once('value'),
    db.ref('wallets/' + uid + '/spent').once('value'),
  ]);
  const spent = typeof spentSnap.val() === 'number' ? spentSnap.val() : 0;
  const level = levelOf(spent);
  const cfg = cfgSnap.val() || {};
  const audioOn = cfg.audio !== false;
  const videoOn = cfg.video !== false;
  const isHost = hostSnap.exists();
  const videoPermission = permSnap.val() === true;
  const liveBanned = banSnap.val() === true;
  return {
    audioLiveOn: audioOn,
    videoLiveOn: videoOn,
    videoPermission,
    canAudioLive: audioOn && !liveBanned,
    canVideoLive: videoOn && !liveBanned && (isHost || videoPermission),
    level,
    spent,
    nextLevelAt: level < LEVELS.length ? LEVELS[level] : 0,
    videoCallLevel: Number.isInteger(cfgSnapVal(cfgSnap).videoCallLevel) ? cfgSnapVal(cfgSnap).videoCallLevel : 5,
    maxSeats: [2, 4, 6, 9].indexOf(cfg.maxSeats) >= 0 ? cfg.maxSeats : 9,
  };
}

// ---------- rewards ----------
//
// rewards/config = { daily: { on, amount }, live: { on, amount, minutes } }
// reward_block/<uid> = true        (this user gets no rewards)
// reward_claims/<uid> = { daily: "2026-11-30", live: "2026-11-30" }
// reward_live/<uid> = { start }     (when the host started this live)

function dayKey() {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
}

// a live day counts (salary days) only when the day's lives add up to this many minutes
async function dayMinutesNeeded() {
  const v = (await db.ref('salary/day_minutes').once('value')).val();
  return typeof v === 'number' && v >= 0 ? v : 60;
}

// gifts_day/<uid>/<day> = coins received that day (gifts + live rewards)
function addDayCoins(uid, amount) {
  return db.ref('gifts_day/' + uid + '/' + dayKey())
    .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
}

async function rewardInfo(uid) {
  const [cfgSnap, blockSnap, claimSnap] = await Promise.all([
    db.ref('rewards/config').once('value'),
    db.ref('reward_block/' + uid).once('value'),
    db.ref('reward_claims/' + uid).once('value'),
  ]);
  const cfg = cfgSnap.val() || {};
  const d = cfg.daily || {};
  const l = cfg.live || {};
  const au = cfg.audio || {};
  const claims = claimSnap.val() || {};
  const blocked = blockSnap.val() === true;
  const today = dayKey();
  return {
    rewardBlocked: blocked,
    dailyOn: d.on === true && !blocked,
    dailyAmount: typeof d.amount === 'number' ? d.amount : 0,
    dailyClaimed: claims.daily === today,
    liveRewardOn: l.on === true && !blocked,
    liveRewardAmount: typeof l.amount === 'number' ? l.amount : 0,
    liveRewardMinutes: typeof l.minutes === 'number' ? l.minutes : 60,
    liveRewardClaimed: claims.live === today,
    audioRewardOn: au.on === true && !blocked,
    audioRewardAmount: typeof au.amount === 'number' ? au.amount : 0,
    audioRewardMinutes: typeof au.minutes === 'number' ? au.minutes : 60,
    audioRewardClaimed: claims.live_audio === today,
  };
}

// mark today's claim; returns true only the first time today
// give the live reward once a day when the host's lives of that type reach the reward time
async function autoLiveReward(uid, audio, totalMinutes) {
  const info = await rewardInfo(uid);
  const on = audio ? info.audioRewardOn : info.liveRewardOn;
  const amount = audio ? info.audioRewardAmount : info.liveRewardAmount;
  const need = audio ? info.audioRewardMinutes : info.liveRewardMinutes;
  if (!on || amount <= 0 || totalMinutes < need) return 0;
  if (!(await db.ref('hosts/' + uid).once('value')).exists()) return 0;
  if (!(await claimToday(uid, audio ? 'live_audio' : 'live'))) return 0;
  await db.ref('salary_gifts/' + monthKey() + '/' + uid)
    .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
  await addDayCoins(uid, amount);
  await db.ref('wallets/' + uid + '/earned')
    .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
  await db.ref('txlog').push({
    type: audio ? 'reward_live_audio' : 'reward_live', to: uid, amount,
    ts: admin.database.ServerValue.TIMESTAMP,
  });
  await rewardDay(uid, amount, audio);
  return amount;
}

// reward_day/<uid>/<day> = live reward coins that day (Live Record "Reward")
async function rewardDay(uid, amount, audio) {
  try {
    await db.ref('reward_day/' + uid + '/' + dayKey()).transaction((c) => (typeof c === 'number' ? c : 0) + amount);
    await logI(uid, 'reward', amount, audio ? 'Audio live reward' : 'Live reward');
  } catch (e) {
    console.error('reward day failed', e);
  }
}

async function claimToday(uid, kind) {
  const today = dayKey();
  const tx = await db.ref('reward_claims/' + uid + '/' + kind).transaction((cur) => {
    if (cur === today) return;
    return today;
  });
  return tx.committed;
}

// ---------- store ----------
//
// store_items/<id>          = { type: 'frame'|'entry'|'vip', name, price, days, image, active, ts }
// user_items/<uid>/<id>     = { type, expires }
// user_equipped/<uid>/<type> = itemId

async function myStore(uid) {
  const [itemsSnap, ownSnap, eqSnap] = await Promise.all([
    db.ref('store_items').once('value'),
    db.ref('user_items/' + uid).once('value'),
    db.ref('user_equipped/' + uid).once('value'),
  ]);
  const items = itemsSnap.val() || {};
  const own = ownSnap.val() || {};
  const eq = eqSnap.val() || {};
  const now = Date.now();
  const owned = {};
  Object.keys(own).forEach((id) => {
    if (own[id] && own[id].expires > now && items[id]) owned[id] = own[id].expires;
  });
  const pick = (type) => {
    const id = eq[type];
    if (!id || !owned[id] || !items[id]) return null;
    return { id, name: items[id].name || '', image: items[id].image || '', expires: owned[id] };
  };
  let vip = null;
  Object.keys(owned).forEach((id) => {
    if (items[id].type === 'vip' && (!vip || owned[id] > vip.expires)) {
      vip = { id, name: items[id].name || 'VIP', image: items[id].image || '', expires: owned[id] };
    }
  });
  const list = Object.keys(items).filter((id) => items[id].active !== false).map((id) => ({
    id,
    type: items[id].type || 'frame',
    name: items[id].name || '',
    price: items[id].price || 0,
    days: items[id].days || 0,
    image: items[id].image || '',
    ownedUntil: owned[id] || 0,
    equipped: eq[items[id].type] === id && !!owned[id],
  })).sort((a, b) => a.price - b.price);
  const roles = Object.keys(ROLE_ITEMS).filter((id) => owned[id]).map((id) => ROLE_ITEMS[id]);
  vip = await autoVip(uid, vip);
  const extra = await myBadges(uid);
  const title = await staffTitle(uid);
  return { items: list, frame: pick('frame'), entry: pick('entry'), vip, roles, extra, title };
}

// ---------- VIP from total recharge ----------
// vip_config = { steps: [200000, 300000, ...], images: { 1: url, ... } }
// vip_manual/<uid> = VIP level the owner gave on the dashboard (0 or missing = none)
const VIP_STEPS = [200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000, 1000000, 1100000];
let VIP_CFG = null;
let VIP_CFG_TS = 0;
async function vipCfg() {
  if (VIP_CFG && Date.now() - VIP_CFG_TS < 60000) return VIP_CFG;
  const c = (await db.ref('vip_config').once('value')).val() || {};
  let steps = Array.isArray(c.steps) ? c.steps.map((x) => parseInt(x, 10)).filter((x) => x > 0) : [];
  if (!steps.length) steps = VIP_STEPS.slice();
  VIP_CFG = { steps, images: c.images && typeof c.images === 'object' ? c.images : {} };
  VIP_CFG_TS = Date.now();
  return VIP_CFG;
}
function vipNum(name) {
  const m = /(\d+)/.exec(String(name || ''));
  return m ? parseInt(m[1], 10) : 1;
}
async function vipLevel(uid) {
  const [r, m, cfg] = await Promise.all([
    db.ref('wallets/' + uid + '/recharged').once('value'),
    db.ref('vip_manual/' + uid).once('value'),
    vipCfg(),
  ]);
  const rech = typeof r.val() === 'number' ? r.val() : 0;
  let lv = 0;
  cfg.steps.forEach((s, i) => { if (rech >= s) lv = i + 1; });
  const man = parseInt(m.val(), 10) || 0;
  return { level: Math.max(lv, man), recharged: rech, steps: cfg.steps, images: cfg.images };
}
// the higher one wins: a VIP bought in the store or the VIP from recharge / owner
async function autoVip(uid, bought) {
  try {
    const v = await vipLevel(uid);
    if (!v.level) return bought;
    if (bought && vipNum(bought.name) >= v.level) return bought;
    return { id: 'auto_vip', name: 'VIP ' + v.level, image: String(v.images[v.level] || ''), expires: 0 };
  } catch (e) {
    console.error('auto vip failed', e);
    return bought;
  }
}

// ---------- badges the owner gives on the dashboard ----------
// badge_config/<id> = { name, image }    user_badges/<uid>/<id> = true
async function myBadges(uid) {
  try {
    const [mine, cfg] = await Promise.all([
      db.ref('user_badges/' + uid).once('value'),
      db.ref('badge_config').once('value'),
    ]);
    const m = mine.val() || {};
    const c = cfg.val() || {};
    return Object.keys(m).filter((id) => m[id] && c[id]).map((id) => ({
      id, name: String(c[id].name || 'Badge').slice(0, 20), image: String(c[id].image || ''),
    }));
  } catch (e) {
    console.error('badges failed', e);
    return [];
  }
}

// role frames also give a badge (shown before the name when entering a live)
const ROLE_ITEMS = {
  ready_ceo: 'CEO', ready_super_admin: 'Super Admin', ready_admin: 'Admin', ready_agency: 'Agency',
  ready_reseller: 'Reseller', ready_host: 'Host', ready_gamer: 'Gamer',
};
const BADGE_ORDER = ['CEO', 'Super Admin', 'Admin', 'Agency', 'Reseller', 'Host', 'Gamer'];

function makeBadges(store, hosting, reseller) {
  const set = new Set(store.roles || []);
  if (hosting.agencyCode) set.add('Agency');
  if (reseller) set.add('Reseller');
  if (hosting.isHost) set.add('Host');
  const out = store.title ? [store.title] : [];
  if (store.vip) out.push(store.vip.name || 'VIP');
  BADGE_ORDER.forEach((b) => { if (set.has(b) && out.indexOf(b) < 0) out.push(b); });
  (store.extra || []).forEach((b) => { if (out.indexOf(b.name) < 0) out.push(b.name); });
  return out;
}

// ---------- ranking (Wealth / Charm / Room / Agency) ----------
//
// rank/<board>/<period key>/<id> = coins          board: wealth | charm | room | agency
// rankby/<board>/<period key>/<id>/<uid> = coins  (who gave them, for the 3 small photos)
// period keys in Bangladesh time: d2026-12-07, w2026-12-07 (Monday of the week), m2026-12
const RANK_BOARDS = ['wealth', 'charm', 'room', 'agency'];

function bdNow() { return new Date(Date.now() + 6 * 3600 * 1000); }

function rankKeys() {
  const t = bdNow();
  const day = t.toISOString().slice(0, 10);
  const back = (t.getUTCDay() + 6) % 7; // days since Monday
  const mon = new Date(t.getTime() - back * 86400000).toISOString().slice(0, 10);
  return { daily: 'd' + day, weekly: 'w' + mon, monthly: 'm' + day.slice(0, 7) };
}

// milliseconds until this period starts again (Bangladesh midnight)
function rankLeft(period) {
  const t = bdNow();
  const start = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  let end = start + 86400000;
  if (period === 'weekly') end = start + (7 - ((t.getUTCDay() + 6) % 7)) * 86400000;
  if (period === 'monthly') end = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1);
  return Math.max(0, end - t.getTime());
}

async function agencyOfHost(hostUid) {
  const h = (await db.ref('hosts/' + hostUid + '/agency').once('value')).val();
  if (h && h !== 'owner') return String(h);
  const own = (await db.ref('agencyOf/' + hostUid).once('value')).val();
  return own ? String(own) : '';
}

// one gift: add the coins to all boards and periods in one write
async function addRanking(sender, receiver, roomId, price) {
  const keys = rankKeys();
  const agency = await agencyOfHost(receiver);
  const inc = admin.database.ServerValue.increment(price);
  const up = {};
  const add = (board, id, by) => {
    Object.keys(keys).forEach((p) => {
      up['rank/' + board + '/' + keys[p] + '/' + id] = inc;
      up['rankby/' + board + '/' + keys[p] + '/' + id + '/' + by] = inc;
    });
  };
  add('wealth', sender, receiver);
  add('charm', receiver, sender);
  add('room', roomId, sender);
  if (agency) add('agency', agency, sender);
  await db.ref().update(up);
}

async function userCard(uid) {
  const u = (await db.ref('users/' + uid).once('value')).val() || {};
  return {
    uid,
    name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 30) : 'ATCLIVE User',
    shortId: u.shortId ? String(u.shortId) : '',
    country: typeof u.country === 'string' ? u.country : '',
  };
}

async function rankEntry(board, key, id, score) {
  if (board === 'agency') {
    const a = (await db.ref('agencies/' + id).once('value')).val() || {};
    const owner = a.owner ? await userCard(a.owner) : { uid: '', country: '' };
    return { id, uid: owner.uid, name: (a.name || 'Agency ' + id).slice(0, 30), shortId: id, country: owner.country, score };
  }
  const c = await userCard(id);
  return { id, uid: id, name: c.name, shortId: c.shortId, country: c.country, score };
}

async function topGivers(board, key, id) {
  const v = (await db.ref('rankby/' + board + '/' + key + '/' + id).orderByValue().limitToLast(3).once('value')).val() || {};
  return Object.keys(v).sort((x, y) => v[y] - v[x]).slice(0, 3);
}

async function ranking(uid, board, period) {
  if (RANK_BOARDS.indexOf(board) < 0) board = 'wealth';
  if (['daily', 'weekly', 'monthly'].indexOf(period) < 0) period = 'daily';
  const key = rankKeys()[period];
  const [snap, cfg] = await Promise.all([
    db.ref('rank/' + board + '/' + key).orderByValue().limitToLast(50).once('value'),
    db.ref('rank_config').once('value'),
  ]);
  const raw = snap.val() || {};
  const ids = Object.keys(raw).sort((x, y) => raw[y] - raw[x]);
  const list = await Promise.all(ids.map((id) => rankEntry(board, key, id, raw[id])));
  await Promise.all(list.slice(0, 3).map(async (e) => { e.top = await topGivers(board, key, e.id); }));
  // my own row
  let myId = uid;
  if (board === 'agency') myId = (await myAgencyCode(uid)) || (await agencyOfHost(uid));
  let me = null;
  if (myId) {
    const pos = ids.indexOf(myId);
    const score = pos >= 0 ? raw[myId] : ((await db.ref('rank/' + board + '/' + key + '/' + myId).once('value')).val() || 0);
    me = Object.assign(await rankEntry(board, key, myId, score), { pos: pos >= 0 ? pos + 1 : 0 });
  }
  const c = cfg.val() || {};
  return { ok: true, board, period, left: rankLeft(period), list, me,
    look: { bg: c.bg || '', f1: c.f1 || '', f2: c.f2 || '', f3: c.f3 || '' } };
}

// ---------- live notification (push to every phone, topic "live") ----------
async function liveNotify(uid, type) {
  const cfg = (await db.ref('live_config/notify').once('value')).val();
  if (cfg === false) return 'off';
  const last = (await db.ref('notify_last/' + uid).once('value')).val();
  if (typeof last === 'number' && Date.now() - last < 30 * 60000) return 'wait';
  await db.ref('notify_last/' + uid).set(Date.now());
  let name = (await db.ref('live_hosts/' + uid + '/name').once('value')).val();
  if (typeof name !== 'string' || !name.trim()) name = await userName(uid);
  name = name.trim().slice(0, 30);
  await admin.messaging().send({
    topic: 'live',
    data: {
      hostId: uid,
      name,
      type: type === 'audio' ? 'audio' : 'video',
      title: name + ' is live now',
      body: type === 'audio' ? 'Join the audio room on ATCLIVE' : 'Tap to watch the live on ATCLIVE',
    },
    android: { priority: 'high', ttl: 20 * 60 * 1000 },
  });
  return 'sent';
}

// ---------- Rocket Box (coins in a rocket, people in the live grab them) ----------
//
// rocket_config            = { on, fee, minEach, minTotal, maxCount, notifyMin, button, icon, anim }
// rockets/<id>             = { room, from, fromName, roomName, total, fee, net, count, shares[], taken, got{uid:coins}, openAt, endAt, done, refund }
// room_rocket/<room>/<id>  = what the live room shows (small rocket + countdown)
// rocket_news              = the last rocket, flies over every live room and the home page
const ROCKET_DEFAULT = { on: true, fee: 20, minEach: 10, minTotal: 100, maxCount: 100, notifyMin: 5000, button: '', icon: '', anim: '' };
const ROCKET_GRAB_TIME = 90 * 1000;

async function rocketCfg() {
  const v = (await db.ref('rocket_config').once('value')).val() || {};
  return Object.assign({}, ROCKET_DEFAULT, v);
}

// first grabber gets the most, the next less, the last the least; the shares add up to net exactly
function rocketShares(net, count, minEach) {
  const extra = net - minEach * count;
  const w = [];
  for (let i = 0; i < count; i++) w.push((count - i) * (0.7 + Math.random() * 0.6));
  w.sort((a, b) => b - a);
  const sum = w.reduce((a, b) => a + b, 0);
  const shares = w.map((x) => minEach + Math.floor(extra * x / sum));
  const given = shares.reduce((a, b) => a + b, 0);
  shares[0] += net - given;
  return shares;
}

// time is over or all shares taken: coins nobody grabbed go back to the sender
async function finishRocket(id) {
  const ref = db.ref('rockets/' + id);
  let left = 0;
  let from = null;
  const tx = await ref.transaction((cur) => {
    left = 0;
    from = null;
    if (!cur) return cur;
    if (cur.done) return;
    const sh = cur.shares || [];
    for (let i = cur.taken || 0; i < sh.length; i++) left += sh[i];
    cur.done = true;
    cur.refund = left;
    from = cur.from;
    return cur;
  });
  if (tx.committed && from && left > 0) {
    await addCoins(from, left);
    await logW(from, 'rocket', left, 'Rocket Box back');
  }
  const r = tx.snapshot.val();
  if (r && r.room) await db.ref('room_rocket/' + r.room + '/' + id).remove();
}

// ---------- wallet + income history ----------
// wlog/<uid>/<push> = { t, a, n, ts }  coins in the wallet (a > 0 in, a < 0 out)
// ilog/<uid>/<push> = { t, a, n, ts }  income (gifts received, live rewards)
// income_kind/<month>/<uid>/<kind> = coins this month by kind (gift | reward)
// wallets/<uid>/recharged = all coins recharged (makes the VIP level)
function logW(uid, t, a, n) {
  if (!uid || !a) return Promise.resolve();
  return db.ref('wlog/' + uid).push({ t, a, n: String(n || '').slice(0, 40), ts: admin.database.ServerValue.TIMESTAMP })
    .catch((e) => console.error('wlog failed', e));
}
function logI(uid, t, a, n) {
  if (!uid || !a) return Promise.resolve();
  return Promise.all([
    db.ref('ilog/' + uid).push({ t, a, n: String(n || '').slice(0, 40), ts: admin.database.ServerValue.TIMESTAMP }),
    db.ref('income_kind/' + monthKey() + '/' + uid + '/' + t).transaction((c) => (typeof c === 'number' ? c : 0) + a),
  ]).catch((e) => console.error('ilog failed', e));
}
function addRecharged(uid, a) {
  if (!uid || !(a > 0)) return Promise.resolve();
  return db.ref('wallets/' + uid + '/recharged').transaction((c) => (typeof c === 'number' ? c : 0) + a)
    .catch((e) => console.error('recharged failed', e));
}
async function readLog(path, max) {
  const v = (await db.ref(path).orderByKey().limitToLast(max).once('value')).val() || {};
  return Object.keys(v).reverse().map((k) => ({
    t: String(v[k].t || ''), a: typeof v[k].a === 'number' ? v[k].a : 0, n: String(v[k].n || ''),
    ts: typeof v[k].ts === 'number' ? v[k].ts : 0,
  }));
}

// game level: all game chips a user has bet (game_users/<uid>/played)
const GAME_LEVELS = [0, 5000, 20000, 100000, 300000, 1000000, 3000000, 10000000, 30000000, 100000000];
function gameLevelOf(played) {
  let lv = 1;
  for (let i = 0; i < GAME_LEVELS.length; i++) if (played >= GAME_LEVELS[i]) lv = i + 1;
  return lv;
}

// ---------- staff titles (given on the master dashboard) ----------
// staff_titles/<uid> = { title, country }
const STAFF_TITLES = ['CEO', 'Manager', 'Country Manager', 'Country Admin', 'Super Admin', 'Admin', 'Reseller', 'CSR', 'Agency', 'Official'];
async function staffTitle(uid) {
  try {
    const t = (await db.ref('staff_titles/' + uid).once('value')).val();
    return t && STAFF_TITLES.indexOf(t.title) >= 0 ? String(t.title) : '';
  } catch (e) {
    return '';
  }
}

// ---------- broadcast (Explore page: big gifts, rockets, game wins, stars) ----------
// broadcast/<push> = { kind, uid, name, shortId, text, sub, amount, room, ts }
async function pushBroadcast(item) {
  try {
    const sid = item.uid ? (await db.ref('wallets/' + item.uid + '/shortId').once('value')).val() : '';
    await db.ref('broadcast').push(Object.assign({ shortId: sid ? String(sid) : '' }, item, { ts: admin.database.ServerValue.TIMESTAMP }));
  } catch (e) {
    console.error('broadcast failed', e);
  }
}
// ---------- gift banner (every gift flies over every screen of the app) ----------
// gift_banner/<push> = { name, sid, to, toSid, gift, emoji, icon, price, room, channel, audio, ts }
async function pushGiftBanner(item) {
  try {
    await db.ref('gift_banner').push(Object.assign({}, item, { ts: admin.database.ServerValue.TIMESTAMP }));
    // keep the list small: now and then remove banners older than 10 minutes
    if (Math.random() < 0.1) {
      const old = await db.ref('gift_banner').orderByChild('ts').endAt(Date.now() - 10 * 60000).limitToFirst(200).once('value');
      const up = {};
      old.forEach((c) => { up[c.key] = null; });
      if (Object.keys(up).length) await db.ref('gift_banner').update(up);
    }
  } catch (e) {
    console.error('gift banner failed', e);
  }
}
async function broadcastMin() {
  const v = (await db.ref('broadcast_config/min').once('value')).val();
  return typeof v === 'number' && v > 0 ? v : 1000;
}

// ---------- Star bonus (gift coins a host gets in one day, Bangladesh time) ----------
// star_config = { on, steps: [{ need, bonus }], off: { uid: true } }
// star_day/<uid>/<day> = gift coins today      star_got/<uid>/<day> = highest star already paid
const STAR_STEPS = [
  { need: 100000, bonus: 5000 }, { need: 200000, bonus: 10000 }, { need: 300000, bonus: 20000 },
  { need: 400000, bonus: 30000 }, { need: 500000, bonus: 40000 }, { need: 600000, bonus: 50000 },
  { need: 700000, bonus: 60000 },
];
async function starCfg() {
  const c = (await db.ref('star_config').once('value')).val() || {};
  let steps = Array.isArray(c.steps) ? c.steps.map((x) => ({ need: parseInt(x && x.need, 10) || 0, bonus: parseInt(x && x.bonus, 10) || 0 }))
    .filter((x) => x.need > 0) : [];
  if (!steps.length) steps = STAR_STEPS.slice();
  return { on: c.on === true, steps, off: c.off && typeof c.off === 'object' ? c.off : {} };
}
function starLevel(steps, coins) {
  let lv = 0;
  steps.forEach((x, i) => { if (coins >= x.need) lv = i + 1; });
  return lv;
}
async function addStarCoins(hostId, price, hostName, roomId) {
  try {
    const day = dayKey();
    const tx = await db.ref('star_day/' + hostId + '/' + day).transaction((c) => (typeof c === 'number' ? c : 0) + price);
    const coins = tx.snapshot.val() || 0;
    const cfg = await starCfg();
    const lv = starLevel(cfg.steps, coins);
    if (!lv) return;
    let from = 0;
    const got = await db.ref('star_got/' + hostId + '/' + day).transaction((c) => {
      from = typeof c === 'number' ? c : 0;
      return lv > from ? lv : undefined;
    });
    if (!got.committed || lv <= from) return;
    let bonus = 0;
    if (cfg.on && !cfg.off[hostId]) {
      for (let i = from; i < lv; i++) bonus += cfg.steps[i].bonus > 0 ? cfg.steps[i].bonus : 0;
    }
    if (bonus > 0) {
      await db.ref('wallets/' + hostId + '/earned').transaction((c) => (typeof c === 'number' ? c : 0) + bonus);
      await logI(hostId, 'star', bonus, 'Star Bonus · ' + lv + ' Star');
      await db.ref('txlog').push({ type: 'star_bonus', to: hostId, amount: bonus, star: lv, ts: admin.database.ServerValue.TIMESTAMP });
    }
    await db.ref('star_event/' + hostId).set({ level: lv, bonus, day, ts: admin.database.ServerValue.TIMESTAMP });
    await pushBroadcast({ kind: 'star', uid: hostId, name: hostName, text: 'Reached ' + lv + ' Star', sub: bonus > 0 ? 'Bonus +' + bonus : 'Today ' + coins, amount: bonus, room: roomId || hostId });
  } catch (e) {
    console.error('star failed', e);
  }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'POST only' });
  }
  const body = req.body || {};

  try {
    // ----- admin (owner password) actions: no app login needed -----
    if (typeof body.action === 'string' && body.action.startsWith('admin_')) {
      if (!isAdmin(body)) return res.status(403).json({ error: 'wrong password' });

      if (body.action === 'admin_make_agency') {
        const ownerUid = await uidFromShortId(body.shortId);
        if (!ownerUid) return res.status(404).json({ error: 'user not found' });
        const existing = await myAgencyCode(ownerUid);
        if (existing) return res.status(200).json({ ok: true, agencyCode: existing, already: true });
        const counter = await db
          .ref('counters/agency')
          .transaction((c) => (c || 20000) + 1);
        const code = String(counter.snapshot.val());
        const name = (typeof body.name === 'string' && body.name.trim())
          ? body.name.trim().slice(0, 30)
          : (await userName(ownerUid)) + ' Agency';
        await db.ref('agencies/' + code).set({
          owner: ownerUid,
          name,
          ts: admin.database.ServerValue.TIMESTAMP,
        });
        await db.ref('agencyOf/' + ownerUid).set(code);
        return res.status(200).json({ ok: true, agencyCode: code, name });
      }

      if (body.action === 'admin_remove_agency') {
        const code = String(body.agencyCode || '').trim();
        const agency = (await db.ref('agencies/' + code).once('value')).val();
        if (!agency) return res.status(404).json({ error: 'agency not found' });
        const hosts = (await db.ref('agency_hosts/' + code).once('value')).val() || {};
        for (const hostUid of Object.keys(hosts)) {
          await db.ref('hosts/' + hostUid).remove();
        }
        const requests = (await db.ref('host_requests/' + code).once('value')).val() || {};
        for (const reqUid of Object.keys(requests)) {
          await db.ref('host_pending/' + reqUid).remove();
        }
        await db.ref('agency_hosts/' + code).remove();
        await db.ref('host_requests/' + code).remove();
        await db.ref('agencyOf/' + agency.owner).remove();
        await db.ref('agencies/' + code).remove();
        return res.status(200).json({ ok: true });
      }

      // owner can make anyone a host directly (or remove), without an agency
      if (body.action === 'admin_set_host') {
        const hostUid = await uidFromShortId(body.shortId);
        if (!hostUid) return res.status(404).json({ error: 'user not found' });
        if (body.on === false || body.on === 'false') {
          await removeHost(hostUid);
        } else {
          await makeHost(hostUid, 'owner', 'both');
          await db.ref('host_pending/' + hostUid).remove();
        }
        return res.status(200).json({ ok: true });
      }

      if (body.action === 'admin_list_agencies') {
        const all = (await db.ref('agencies').once('value')).val() || {};
        const list = [];
        for (const code of Object.keys(all)) {
          const count = (await db.ref('agency_hosts/' + code).once('value')).numChildren();
          const ownerShort = (await db.ref('wallets/' + all[code].owner + '/shortId').once('value')).val();
          list.push({ agencyCode: code, name: all[code].name, ownerId: ownerShort || '', hosts: count });
        }
        return res.status(200).json({ ok: true, agencies: list });
      }

      return res.status(400).json({ error: 'unknown admin action' });
    }

    // ----- app actions: need a logged-in user -----
    const uid = await getUid(body.idToken);
    if (!uid) return res.status(401).json({ error: 'login required' });

    // mini games (free chips only) live in _game.js
    if (typeof body.action === 'string' && body.action.indexOf('pk_') === 0) {
      const out = await require('./_pk.js').appAction(db, admin, uid, body);
      return res.status(out.status).json(out.json);
    }
    if (typeof body.action === 'string' && body.action.indexOf('game_') === 0) {
      const out = await require('./_game.js').appAction(db, admin, uid, body);
      return res.status(out.status).json(out.json);
    }

    // remember which device this account uses
    const deviceId = cleanDevice(body.deviceId);
    if (body.action === 'register') {
      const now = admin.database.ServerValue.TIMESTAMP;
      const metaRef = db.ref('user_meta/' + uid);
      await metaRef.child('firstSeen').transaction((cur) => cur || Date.now());
      await metaRef.child('lastSeen').set(now);
      if (deviceId) {
        await metaRef.child('lastDevice').set(deviceId);
        await db.ref('user_devices/' + uid + '/' + deviceId).set(now);
        await db.ref('device_users/' + deviceId + '/' + uid).set(now);
      }
    }

    const ban = await banState(uid);
    if ((ban.idBanned || ban.deviceBanned) && body.action !== 'register') {
      return res.status(403).json({ error: 'banned', ...ban });
    }

    if (body.action === 'register') {
      const wallet = await ensureWallet(uid);
      const reseller = (await db.ref('resellers/' + uid).once('value')).val() === true;
      const hosting = await hostingStatus(uid);
      const names = {};
      for (const code of [hosting.hostAgency, hosting.agencyCode]) {
        if (code && code !== 'owner' && !names[code]) {
          names[code] = (await db.ref('agencies/' + code + '/name').once('value')).val() || 'Agency';
        }
      }
      const store = await myStore(uid);
      return res.status(200).json({
        ok: true, ...wallet, reseller, ...hosting, ...ban, ...(await rewardInfo(uid)),
        ...(await liveAccess(uid)),
        frame: store.frame, entry: store.entry, vip: store.vip,
        badges: makeBadges(store, hosting, reseller),
        banned: ban.idBanned || ban.deviceBanned,
        hostAgencyName: names[hosting.hostAgency] || '',
        agencyName: names[hosting.agencyCode] || '',
      });
    }

    if (body.action === 'gifts') {
      const list = (await giftList()).filter((g) => g.on !== false).map((g) => ({
        id: g.id, name: g.name, emoji: g.emoji || '', price: giftNum(g.price), icon: g.icon || '', anim: g.anim || '',
      }));
      return res.status(200).json({ ok: true, gifts: list });
    }

    if (body.action === 'gift') {
      let gift = null;
      if (typeof body.giftId === 'string' && body.giftId) {
        const g = (await giftList()).find((x) => x.id === body.giftId && x.on !== false);
        if (g) gift = { label: giftLabel(g), price: giftNum(g.price), icon: g.icon || '', anim: g.anim || '', emoji: g.emoji || '', gname: g.name };
      } else {
        const g = GIFTS[parseInt(body.giftIndex, 10)];
        if (g) gift = { label: g.label, price: g.price, icon: '', anim: '', emoji: g.label.split(' ')[0], gname: g.label.split(' ').slice(1).join(' ') };
      }
      const hostId = typeof body.hostId === 'string' ? body.hostId : '';
      if (!gift) return res.status(400).json({ error: 'bad gift' });
      if (!hostId || hostId === uid) {
        return res.status(400).json({ error: 'bad host' });
      }
      // roomId = the live room (video host or audio room owner); the gift can go to
      // the room host or to anyone sitting in that room
      const roomId = typeof body.roomId === 'string' && body.roomId ? body.roomId : hostId;
      const live = await db.ref('live_hosts/' + roomId).once('value');
      if (!live.exists()) {
        return res.status(400).json({ error: 'host not live' });
      }
      if (!(await db.ref('wallets/' + hostId).once('value')).exists()) {
        return res.status(400).json({ error: 'bad host' });
      }
      if (!(await takeCoins(uid, gift.price))) {
        return res.status(402).json({ error: 'not enough coins' });
      }
      // show the gift in the live first, then save the totals together
      // video live: show it in the room (also when it goes to a guest on a seat)
      if (roomId === hostId || body.video === true) {
        const event = {
          name: cleanName(body.name),
          gift: gift.label,
          price: gift.price,
          toUid: hostId,
          ts: admin.database.ServerValue.TIMESTAMP,
        };
        if (gift.icon) event.icon = gift.icon;
        if (gift.anim) event.anim = gift.anim;
        if (roomId !== hostId) event.to = cleanName(body.toName);
        await db.ref('live_gifts/' + roomId).push(event);
      }
      const add = (cur) => (typeof cur === 'number' ? cur : 0) + gift.price;
      await Promise.all([
        db.ref('salary_gifts/' + monthKey() + '/' + hostId).transaction(add),
        addDayCoins(hostId, gift.price),
        require('./_pk.js').addGift(db, hostId, uid, gift.price).catch((e) => console.error('pk gift failed', e)),
        db.ref('wallets/' + uid + '/spent').transaction(add),
        db.ref('wallets/' + hostId + '/earned').transaction(add),
        addRanking(uid, hostId, roomId, gift.price).catch((e) => console.error('ranking failed', e)),
        logW(uid, 'gift', -gift.price, gift.label + ' to ' + (body.toName ? cleanName(body.toName) : 'host')),
        logI(hostId, 'gift', gift.price, gift.label + ' from ' + cleanName(body.name)),
      ]);
      const hostNameNow = (((await db.ref('live_hosts/' + hostId + '/name').once('value')).val()) || (body.toName ? cleanName(body.toName) : 'Host'));
      // gift banner for everyone: who sent what to whom (names + IDs) and where to watch
      const roomInfo = live.val() || {};
      const [fromSid, toSid] = await Promise.all([
        db.ref('wallets/' + uid + '/shortId').once('value'),
        db.ref('wallets/' + hostId + '/shortId').once('value'),
      ]);
      await pushGiftBanner({
        name: cleanName(body.name), sid: String(fromSid.val() || ''),
        to: String(hostNameNow).slice(0, 30), toSid: String(toSid.val() || ''),
        gift: String(gift.gname || gift.label).slice(0, 30), emoji: gift.emoji || '', icon: gift.icon || '', price: gift.price, room: roomId,
        channel: typeof roomInfo.channel === 'string' ? roomInfo.channel : '', audio: roomInfo.type === 'audio',
      });
      await addStarCoins(hostId, gift.price, String(hostNameNow).slice(0, 30), roomId);
      if (gift.price >= (await broadcastMin())) {
        await pushBroadcast({ kind: 'gift', uid, name: cleanName(body.name), text: 'Sent ' + gift.label, sub: 'to ' + String(hostNameNow).slice(0, 30), amount: gift.price, room: roomId });
      }
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, coins, anim: gift.anim || '' });
    }

    if (body.action === 'transfer') {
      const isReseller = (await db.ref('resellers/' + uid).once('value')).val() === true;
      if (!isReseller) return res.status(403).json({ error: 'not a reseller' });

      const amount = parseInt(body.amount, 10);
      const toShortId = String(body.toShortId || '').trim();
      if (!(amount >= 1 && amount <= 1000000)) {
        return res.status(400).json({ error: 'bad amount' });
      }
      if (!/^\d{3,12}$/.test(toShortId)) {
        return res.status(400).json({ error: 'bad user id' });
      }
      const toUid = (await db.ref('shortIds/' + toShortId).once('value')).val();
      if (!toUid) return res.status(404).json({ error: 'user not found' });
      if (toUid === uid) return res.status(400).json({ error: 'same user' });

      if (!(await takeCoins(uid, amount))) {
        return res.status(402).json({ error: 'not enough coins' });
      }
      try {
        await addCoins(toUid, amount);
      } catch (e) {
        await addCoins(uid, amount); // give back
        throw e;
      }
      const fromSid = (await db.ref('wallets/' + uid + '/shortId').once('value')).val() || '';
      await Promise.all([
        logW(uid, 'send', -amount, 'Sent to ID ' + toShortId),
        logW(toUid, 'recharge', amount, 'Recharge from ID ' + fromSid),
        addRecharged(toUid, amount),
      ]);
      await db.ref('txlog').push({
        type: 'transfer',
        from: uid,
        to: toUid,
        amount,
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, coins });
    }

    // equipped frame + VIP of other people (audio seats, live host, stage guest)
    if (body.action === 'looks') {
      const list = Array.isArray(body.uids) ? body.uids : [];
      const uids = list.filter((u) => typeof u === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(u)).slice(0, 30);
      const items = (await db.ref('store_items').once('value')).val() || {};
      const now = Date.now();
      const looks = {};
      await Promise.all(uids.map(async (u) => {
        const [ownSnap, eqSnap] = await Promise.all([
          db.ref('user_items/' + u).once('value'),
          db.ref('user_equipped/' + u + '/frame').once('value'),
        ]);
        const own = ownSnap.val() || {};
        const fid = eqSnap.val();
        const look = {};
        if (fid && own[fid] && own[fid].expires > now && items[fid] && items[fid].image) {
          look.frame = { image: items[fid].image };
        }
        let best = null;
        Object.keys(own).forEach((id) => {
          if (items[id] && items[id].type === 'vip' && own[id].expires > now && (!best || own[id].expires > best.expires)) {
            best = { name: items[id].name || 'VIP', image: items[id].image || '', expires: own[id].expires };
          }
        });
        const v = await autoVip(u, best);
        if (v) look.vip = { name: v.name, image: v.image || '' };
        looks[u] = look;
      }));
      return res.status(200).json({ ok: true, looks });
    }

    // ---------- report and block ----------
    if (body.action === 'report') {
      const target = String(body.targetUid || '');
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(target) || target === uid) return res.status(400).json({ error: 'bad user' });
      if (!(await db.ref('wallets/' + target).once('value')).exists()) return res.status(404).json({ error: 'user not found' });
      const REASONS = ['nudity', 'abuse', 'spam', 'fake', 'minor', 'other'];
      const reason = REASONS.indexOf(body.reason) >= 0 ? body.reason : 'other';
      const where = ['live', 'audio', 'chat', 'profile'].indexOf(body.where) >= 0 ? body.where : 'app';
      const rate = await db.ref('report_rate/' + uid + '/' + dayKey()).transaction((c) => (typeof c === 'number' ? c : 0) + 1);
      if (rate.snapshot.val() > 30) return res.status(429).json({ error: 'too many reports today' });
      await db.ref('reports').push({ from: uid, to: target, reason, where, ts: admin.database.ServerValue.TIMESTAMP });
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'block' || body.action === 'unblock') {
      const target = String(body.targetUid || '');
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(target) || target === uid) return res.status(400).json({ error: 'bad user' });
      if (body.action === 'block') {
        const count = (await db.ref('blocks/' + uid).once('value')).numChildren();
        if (count >= 500) return res.status(400).json({ error: 'block list full' });
        await db.ref('blocks/' + uid + '/' + target).set(admin.database.ServerValue.TIMESTAMP);
      } else {
        await db.ref('blocks/' + uid + '/' + target).remove();
      }
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'blocked_list') {
      const all = (await db.ref('blocks/' + uid).once('value')).val() || {};
      const list = await Promise.all(Object.keys(all).map(async (u) => ({
        uid: u,
        name: await userName(u),
        shortId: (await db.ref('wallets/' + u + '/shortId').once('value')).val() || '',
        ts: all[u],
      })));
      list.sort((x, y) => (y.ts || 0) - (x.ts || 0));
      return res.status(200).json({ ok: true, list });
    }

    // can I enter this host's live or room? (the host may have blocked me)
    if (body.action === 'block_check') {
      const host = String(body.hostId || '');
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(host)) return res.status(200).json({ ok: true, blocked: false });
      const blocked = (await db.ref('blocks/' + host + '/' + uid).once('value')).exists();
      return res.status(200).json({ ok: true, blocked });
    }

    if (body.action === 'store_list') {
      const store = await myStore(uid);
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, coins, ...store });
    }

    if (body.action === 'store_buy') {
      const id = String(body.itemId || '');
      const item = id ? (await db.ref('store_items/' + id).once('value')).val() : null;
      if (!item || item.active === false) return res.status(404).json({ error: 'item not found' });
      const price = typeof item.price === 'number' ? item.price : 0;
      if (price > 0 && !(await takeCoins(uid, price))) {
        return res.status(402).json({ error: 'not enough coins' });
      }
      const days = item.days > 0 ? item.days : 30;
      await db.ref('user_items/' + uid + '/' + id).transaction((cur) => {
        const base = cur && cur.expires > Date.now() ? cur.expires : Date.now();
        return { type: item.type || 'frame', expires: base + days * 86400000 };
      });
      if (item.type !== 'vip') await db.ref('user_equipped/' + uid + '/' + (item.type || 'frame')).set(id);
      await db.ref('txlog').push({
        type: 'store_buy', from: uid, amount: price, item: item.name || id,
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      if (price > 0) await logW(uid, 'store', -price, 'Store: ' + (item.name || id));
      const store = await myStore(uid);
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, coins, ...store });
    }

    // use or take off a frame / entry I own
    if (body.action === 'store_equip') {
      const type = body.type === 'entry' ? 'entry' : 'frame';
      const id = String(body.itemId || '');
      if (!id) {
        await db.ref('user_equipped/' + uid + '/' + type).remove();
      } else {
        const own = (await db.ref('user_items/' + uid + '/' + id).once('value')).val();
        if (!own || own.expires <= Date.now() || own.type !== type) {
          return res.status(403).json({ error: 'not owned' });
        }
        await db.ref('user_equipped/' + uid + '/' + type).set(id);
      }
      return res.status(200).json({ ok: true, ...(await myStore(uid)) });
    }

    if (body.action === 'reward_status') {
      return res.status(200).json({ ok: true, ...(await rewardInfo(uid)) });
    }

    if (body.action === 'daily_checkin') {
      const info = await rewardInfo(uid);
      if (!info.dailyOn || info.dailyAmount <= 0) return res.status(400).json({ error: 'reward off' });
      if (!(await claimToday(uid, 'daily'))) return res.status(409).json({ error: 'already claimed' });
      await ensureWallet(uid);
      await addCoins(uid, info.dailyAmount);
      await db.ref('txlog').push({
        type: 'reward_daily', to: uid, amount: info.dailyAmount,
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      await logW(uid, 'daily', info.dailyAmount, 'Daily check-in');
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, amount: info.dailyAmount, coins });
    }

    // can I go live right now? (asked every time GO LIVE is tapped)
    // ----- Wallet page: coins, recharge total, history -----
    if (body.action === 'wallet_page') {
      const [w, ch, list, v] = await Promise.all([
        db.ref('wallets/' + uid).once('value'),
        db.ref('game_chips/' + uid + '/chips').once('value'),
        readLog('wlog/' + uid, 60),
        vipLevel(uid),
      ]);
      const wl = w.val() || {};
      const next = v.steps[v.level] || 0;
      return res.status(200).json({
        ok: true,
        coins: typeof wl.coins === 'number' ? wl.coins : 0,
        recharged: typeof wl.recharged === 'number' ? wl.recharged : 0,
        spent: typeof wl.spent === 'number' ? wl.spent : 0,
        chips: typeof ch.val() === 'number' ? ch.val() : 0,
        vip: v.level, nextVip: next,
        list,
      });
    }

    // ----- Income page: this month, today, all time, where it came from -----
    if (body.action === 'income_page') {
      const m = monthKey();
      const [mg, td, w, kinds, list] = await Promise.all([
        db.ref('salary_gifts/' + m + '/' + uid).once('value'),
        db.ref('gifts_day/' + uid + '/' + dayKey()).once('value'),
        db.ref('wallets/' + uid + '/earned').once('value'),
        db.ref('income_kind/' + m + '/' + uid).once('value'),
        readLog('ilog/' + uid, 60),
      ]);
      const k = kinds.val() || {};
      const star = typeof k.star === 'number' ? k.star : 0;
      const month = (typeof mg.val() === 'number' ? mg.val() : 0) + star;
      const gift = typeof k.gift === 'number' ? k.gift : 0;
      const reward = typeof k.reward === 'number' ? k.reward : 0;
      return res.status(200).json({
        ok: true, monthKey: m, month,
        today: typeof td.val() === 'number' ? td.val() : 0,
        total: typeof w.val() === 'number' ? w.val() : 0,
        parts: { gift, reward, star, other: Math.max(0, month - gift - reward - star) },
        list,
      });
    }

    // ----- live screen: Star, today's coins, host rank -----
    if (body.action === 'star_state') {
      const h = String(body.hostId || uid).replace(/[.#$\[\]\/]/g, '');
      const day = dayKey();
      const [sd, cfg, ev, rk] = await Promise.all([
        db.ref('star_day/' + h + '/' + day).once('value'),
        starCfg(),
        db.ref('star_event/' + h).once('value'),
        db.ref('rank/charm/' + rankKeys().daily).orderByValue().limitToLast(50).once('value'),
      ]);
      const coins = typeof sd.val() === 'number' ? sd.val() : 0;
      const lv = starLevel(cfg.steps, coins);
      const next = cfg.steps[lv] || null;
      const rv = rk.val() || {};
      const order = Object.keys(rv).sort((x, y) => (rv[y] || 0) - (rv[x] || 0));
      const pos = order.indexOf(h) + 1;
      const e = ev.val() || {};
      return res.status(200).json({
        ok: true, coins, star: lv, bonusOn: cfg.on && !cfg.off[h],
        next: next ? next.need : 0, nextBonus: next && cfg.on && !cfg.off[h] ? next.bonus : 0,
        rank: pos,
        event: e.day === day ? { level: e.level || 0, bonus: e.bonus || 0, ts: e.ts || 0 } : null,
      });
    }

    // ----- Explore page: broadcast + official / popular rooms -----
    if (body.action === 'explore') {
      const [bc, lh, st] = await Promise.all([
        db.ref('broadcast').orderByKey().limitToLast(30).once('value'),
        db.ref('live_hosts').once('value'),
        db.ref('staff_titles').once('value'),
      ]);
      const bv = bc.val() || {};
      const broadcast = Object.keys(bv).reverse().map((k) => bv[k]).filter((x) => x && x.text).map((x) => ({
        kind: String(x.kind || ''), uid: String(x.uid || ''), name: String(x.name || '').slice(0, 30), shortId: String(x.shortId || ''),
        text: String(x.text || '').slice(0, 40), sub: String(x.sub || '').slice(0, 40), amount: typeof x.amount === 'number' ? x.amount : 0,
        room: String(x.room || ''), ts: typeof x.ts === 'number' ? x.ts : 0,
      }));
      const titles = st.val() || {};
      const today = dayKey();
      const official = [];
      const popular = [];
      const hosts = lh.val() || {};
      Object.keys(hosts).forEach((id) => {
        const hh = hosts[id] || {};
        if (hh.isLive !== true || typeof hh.channel !== 'string' || !hh.channel.trim()) return;
        const t = titles[id] && STAFF_TITLES.indexOf(titles[id].title) >= 0 ? titles[id].title : '';
        const room = {
          id, name: typeof hh.name === 'string' && hh.name.trim() ? hh.name.trim().slice(0, 30) : 'ATCLIVE Host',
          channel: hh.channel.trim(), shortId: hh.shortId ? String(hh.shortId) : '', audio: hh.type === 'audio',
          title: t, liveTitle: typeof hh.title === 'string' ? hh.title.slice(0, 30) : '',
          score: 0,
        };
        if (t) official.push(room); else popular.push(room);
      });
      await Promise.all(official.concat(popular).map(async (r) => {
        const v = (await db.ref('star_day/' + r.id + '/' + today).once('value')).val();
        r.score = typeof v === 'number' ? v : 0;
      }));
      const byScore = (a, b) => b.score - a.score;
      official.sort(byScore);
      popular.sort(byScore);
      return res.status(200).json({ ok: true, broadcast, official, popular });
    }

    // ----- my short bio (profile page), user_bio/<uid> -----
    if (body.action === 'set_bio') {
      const bio = String(body.bio || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
      await db.ref('user_bio/' + uid).set(bio);
      return res.status(200).json({ ok: true, bio });
    }

    // ----- profile card (tap on anyone) -----
    if (body.action === 'card') {
      const t = String(body.uid || '');
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(t)) return res.status(400).json({ error: 'bad user' });
      const month = rankKeys().monthly;
      const [us, ws, hosting, store, rs, lv, st, fo, top] = await Promise.all([
        db.ref('users/' + t).once('value'), db.ref('wallets/' + t).once('value'), hostingStatus(t), myStore(t),
        db.ref('resellers/' + t).once('value'), db.ref('live_hosts/' + t + '/isLive').once('value'),
        db.ref('follow_stats/' + t).once('value'), db.ref('follows/' + uid + '/' + t).once('value'),
        db.ref('rankby/charm/' + month + '/' + t).orderByValue().limitToLast(3).once('value'),
      ]);
      const [gp, ms, mg, bs] = await Promise.all([
        db.ref('game_users/' + t + '/played').once('value'),
        db.ref('live_stats/' + monthKey() + '/' + t).once('value'),
        db.ref('salary_gifts/' + monthKey() + '/' + t).once('value'),
        db.ref('user_bio/' + t).once('value'),
      ]);
      const u = us.val() || {};
      const w = ws.val() || {};
      const stats = st.val() || {};
      const topRaw = top.val() || {};
      const topIds = Object.keys(topRaw).sort((x, y) => topRaw[y] - topRaw[x]);
      const topList = await Promise.all(topIds.map(async (id) => ({ uid: id, name: await userName(id) })));
      const code = hosting.hostAgency && hosting.hostAgency !== 'owner' ? hosting.hostAgency : hosting.agencyCode;
      let agency = null;
      if (code) {
        const a = (await db.ref('agencies/' + code).once('value')).val() || {};
        agency = { code: String(code), name: String(a.name || 'Agency ' + code).slice(0, 30), owner: a.owner || '' };
      }
      return res.status(200).json({
        ok: true,
        uid: t,
        name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 30) : 'ATCLIVE User',
        shortId: String(w.shortId || u.shortId || ''),
        country: typeof u.country === 'string' ? u.country : '',
        level: levelOf(typeof w.spent === 'number' ? w.spent : 0),
        badges: makeBadges(store, hosting, rs.val() === true),
        frame: store.frame && store.frame.image ? store.frame.image : '',
        vip: store.vip ? store.vip.name || 'VIP' : '',
        received: typeof w.earned === 'number' ? w.earned : 0,
        followers: Math.max(0, stats.followers || 0),
        following: Math.max(0, stats.following || 0),
        isFollowing: fo.exists(),
        live: lv.val() === true,
        top: topList,
        agency,
        bio: typeof bs.val() === 'string' ? bs.val().slice(0, 80) : '',
        charm: levelOf(typeof w.earned === 'number' ? w.earned : 0),
        gameLevel: gameLevelOf(typeof gp.val() === 'number' ? gp.val() : 0),
        liveDays: Object.keys((ms.val() || {}).days || {}).length,
        liveMinutes: typeof (ms.val() || {}).minutes === 'number' ? ms.val().minutes : 0,
        monthIncome: typeof mg.val() === 'number' ? mg.val() : 0,
        isHost: hosting.isHost === true,
        isAgency: !!hosting.agencyCode,
        hostAgency: hosting.hostAgency || '',
        honor: store.extra || [],
        title: store.title || '',
      });
    }

    // ----- follow -----
    if (body.action === 'follow') {
      const t = String(body.uid || '');
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(t) || t === uid) return res.status(400).json({ error: 'bad user' });
      const on = body.on === true;
      const cur = (await db.ref('follows/' + uid + '/' + t).once('value')).exists();
      if (on !== cur) {
        const inc = admin.database.ServerValue.increment(on ? 1 : -1);
        await db.ref().update({
          ['follows/' + uid + '/' + t]: on ? true : null,
          ['followers/' + t + '/' + uid]: on ? true : null,
          ['follow_stats/' + t + '/followers']: inc,
          ['follow_stats/' + uid + '/following']: inc,
        });
      }
      const n = (await db.ref('follow_stats/' + t + '/followers').once('value')).val() || 0;
      return res.status(200).json({ ok: true, following: on, followers: Math.max(0, n) });
    }

    if (body.action === 'following') {
      const v = (await db.ref('follows/' + uid).once('value')).val() || {};
      return res.status(200).json({ ok: true, uids: Object.keys(v).slice(0, 1000) });
    }

    // ----- private messages -----
    // dm/<a_b>/<id> = { from, text, ts }   (a_b = the two uids, sorted)
    // dm_list/<me>/<other> = { name, last, ts, unread, canReply }
    if (body.action === 'msg_send') {
      const to = String(body.to || '');
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : '';
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(to) || to === uid) return res.status(400).json({ error: 'bad user' });
      if (!text) return res.status(400).json({ error: 'empty' });
      const [toUser, blockedMe, iBlocked, mine, last, cfg, spentS, hostS, agS, rsS] = await Promise.all([
        db.ref('users/' + to + '/name').once('value'), db.ref('blocks/' + to + '/' + uid).once('value'),
        db.ref('blocks/' + uid + '/' + to).once('value'), db.ref('dm_list/' + uid + '/' + to + '/canReply').once('value'),
        db.ref('msg_last/' + uid).once('value'), db.ref('live_config/msgLevel').once('value'),
        db.ref('wallets/' + uid + '/spent').once('value'), db.ref('hosts/' + uid).once('value'),
        db.ref('agencyOf/' + uid).once('value'), db.ref('resellers/' + uid).once('value'),
      ]);
      if (!toUser.exists()) return res.status(404).json({ error: 'User not found' });
      if (blockedMe.exists()) return res.status(403).json({ error: 'You can\'t message this user' });
      if (iBlocked.exists()) return res.status(403).json({ error: 'Unblock this user first' });
      const now = Date.now();
      if (typeof last.val() === 'number' && now - last.val() < 700) return res.status(429).json({ error: 'Too fast' });
      const need = Number.isInteger(cfg.val()) ? cfg.val() : 6;
      const level = levelOf(typeof spentS.val() === 'number' ? spentS.val() : 0);
      let allowed = level >= need || mine.val() === true || hostS.exists() || !!agS.val() || rsS.val() === true;
      if (!allowed) {
        const roles = (await myStore(uid)).roles || [];
        allowed = roles.some((r) => r === 'CEO' || r === 'Super Admin' || r === 'Admin');
      }
      if (!allowed) return res.status(403).json({ error: 'level', need, level });
      const tid = [uid, to].sort().join('_');
      const myName = await userName(uid);
      const toName = typeof toUser.val() === 'string' ? toUser.val().slice(0, 30) : 'ATCLIVE User';
      const short = text.slice(0, 80);
      await db.ref('dm/' + tid).push({ from: uid, text, ts: now });
      await db.ref().update({
        ['dm_list/' + uid + '/' + to + '/name']: toName,
        ['dm_list/' + uid + '/' + to + '/last']: short,
        ['dm_list/' + uid + '/' + to + '/ts']: now,
        ['dm_list/' + uid + '/' + to + '/unread']: 0,
        ['dm_list/' + to + '/' + uid + '/name']: myName,
        ['dm_list/' + to + '/' + uid + '/last']: short,
        ['dm_list/' + to + '/' + uid + '/ts']: now,
        ['dm_list/' + to + '/' + uid + '/unread']: admin.database.ServerValue.increment(1),
        ['dm_list/' + to + '/' + uid + '/canReply']: true,
        ['msg_last/' + uid]: now,
      });
      return res.status(200).json({ ok: true, ts: now });
    }

    // can I start a chat with this person? (for the lock screen)
    if (body.action === 'msg_can') {
      const to = String(body.to || '');
      const [mine, cfg, spentS, hostS, agS, rsS] = await Promise.all([
        db.ref('dm_list/' + uid + '/' + to + '/canReply').once('value'), db.ref('live_config/msgLevel').once('value'),
        db.ref('wallets/' + uid + '/spent').once('value'), db.ref('hosts/' + uid).once('value'),
        db.ref('agencyOf/' + uid).once('value'), db.ref('resellers/' + uid).once('value'),
      ]);
      const need = Number.isInteger(cfg.val()) ? cfg.val() : 6;
      const level = levelOf(typeof spentS.val() === 'number' ? spentS.val() : 0);
      let can = level >= need || mine.val() === true || hostS.exists() || !!agS.val() || rsS.val() === true;
      if (!can) {
        const roles = (await myStore(uid)).roles || [];
        can = roles.some((r) => r === 'CEO' || r === 'Super Admin' || r === 'Admin');
      }
      return res.status(200).json({ ok: true, can, need, level });
    }

    // ----- Rocket Box -----
    if (body.action === 'rocket_config') {
      const c = await rocketCfg();
      return res.status(200).json({ ok: true, config: c });
    }

    if (body.action === 'rocket_send') {
      const cfg = await rocketCfg();
      if (!cfg.on) return res.status(403).json({ error: 'Rocket Box is closed right now' });
      const room = typeof body.roomId === 'string' ? body.roomId : '';
      const total = parseInt(body.total, 10);
      const count = parseInt(body.count, 10);
      const delay = [30, 60, 120].indexOf(parseInt(body.delay, 10)) >= 0 ? parseInt(body.delay, 10) : 30;
      const live = room ? await db.ref('live_hosts/' + room).once('value') : null;
      if (!live || !live.exists()) return res.status(400).json({ error: 'This live has ended' });
      if (!(total >= cfg.minTotal)) return res.status(400).json({ error: 'At least ' + cfg.minTotal + ' coins' });
      if (!(count >= 1 && count <= cfg.maxCount)) return res.status(400).json({ error: 'People: 1 to ' + cfg.maxCount });
      const fee = Math.floor(total * cfg.fee / 100);
      const net = total - fee;
      if (net < count * cfg.minEach) {
        return res.status(400).json({ error: 'Too few coins: each person needs at least ' + cfg.minEach + ' coins after the fee' });
      }
      if (!(await takeCoins(uid, total))) return res.status(402).json({ error: 'not enough coins' });
      await logW(uid, 'rocket', -total, 'Rocket Box sent');
      const shares = rocketShares(net, count, cfg.minEach);
      const now = Date.now();
      const openAt = now + delay * 1000;
      const endAt = openAt + ROCKET_GRAB_TIME;
      const lv = live.val() || {};
      const fromName = body.name ? cleanName(body.name) : await userName(uid);
      const roomName = typeof lv.name === 'string' && lv.name.trim() ? lv.name.trim().slice(0, 30) : 'Host';
      const ref = db.ref('rockets').push();
      const id = ref.key;
      await ref.set({ room, from: uid, fromName, roomName, total, fee, net, count, shares, taken: 0, openAt, endAt, done: false, ts: now });
      await Promise.all([
        db.ref('room_rocket/' + room + '/' + id).set({ fromName, total, count, openAt, endAt }),
        db.ref('rocket_news').set({ id, room, roomName, fromName, total, ts: now }),
        pushBroadcast({ kind: 'rocket', uid, name: fromName, text: 'Sent a Rocket Box', sub: 'in ' + roomName, amount: total, room }),
      ]);
      if (total >= cfg.notifyMin) {
        try {
          await admin.messaging().send({
            topic: 'live',
            data: {
              hostId: room,
              type: 'rocket',
              title: fromName + ' sent a Rocket Box',
              body: total + ' coins in ' + roomName + '\'s live - tap to grab',
            },
            android: { priority: 'high', ttl: 5 * 60 * 1000 },
          });
        } catch (e) {
          console.error('rocket notify failed', e);
        }
      }
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, id, coins, openAt, endAt });
    }

    if (body.action === 'rocket_grab') {
      const id = String(body.id || '').replace(/[^A-Za-z0-9_-]/g, '');
      const ref = db.ref('rockets/' + id);
      const r = id ? (await ref.once('value')).val() : null;
      if (!r) return res.status(404).json({ error: 'Rocket not found' });
      const now = Date.now();
      if (now < r.openAt) return res.status(400).json({ error: 'not open yet', wait: r.openAt - now });
      if (r.done || now > r.endAt) {
        await finishRocket(id);
        return res.status(200).json({ ok: true, amount: 0, over: true });
      }
      let amount = 0;
      let already = false;
      const tx = await ref.transaction((cur) => {
        amount = 0;
        already = false;
        if (!cur) return cur;
        cur.got = cur.got || {};
        if (cur.got[uid]) {
          already = true;
          amount = cur.got[uid];
          return;
        }
        const i = cur.taken || 0;
        if (cur.done || i >= cur.count) return;
        amount = cur.shares[i];
        cur.got[uid] = amount;
        cur.taken = i + 1;
        return cur;
      });
      if (tx.committed && amount > 0 && !already) {
        await addCoins(uid, amount);
        await logW(uid, 'rocket', amount, 'Rocket Box from ' + cleanName(r.fromName));
      }
      const after = tx.snapshot.val() || r;
      if ((after.taken || 0) >= after.count) await finishRocket(id);
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({
        ok: true, amount, already, coins, fromName: r.fromName,
        taken: after.taken || 0, count: after.count, over: amount === 0 && !already,
      });
    }

    if (body.action === 'rocket_finish') {
      const id = String(body.id || '').replace(/[^A-Za-z0-9_-]/g, '');
      const r = id ? (await db.ref('rockets/' + id).once('value')).val() : null;
      if (r && !r.done && (Date.now() > r.endAt || (r.taken || 0) >= r.count)) await finishRocket(id);
      return res.status(200).json({ ok: true });
    }

    if (body.action === 'ranking') {
      return res.status(200).json(await ranking(uid, String(body.board || ''), String(body.period || '')));
    }

    if (body.action === 'live_access') {
      const hosting = await hostingStatus(uid);
      return res.status(200).json({ ok: true, ...hosting, liveBanned: ban.liveBanned, ...(await liveAccess(uid)) });
    }

    // tell the server my live started (call right after going live)
    if (body.action === 'live_start') {
      if (ban.liveBanned) return res.status(403).json({ error: 'live banned' });
      const access = await liveAccess(uid);
      const type = body.liveType === 'video' ? 'video' : body.liveType === 'audio' ? 'audio' : '';
      const ok = type === 'video' ? access.canVideoLive
        : type === 'audio' ? access.canAudioLive
          : access.canVideoLive || access.canAudioLive;
      if (!ok) return res.status(403).json({ error: 'live closed' });
      await db.ref('reward_live/' + uid).set({ start: admin.database.ServerValue.TIMESTAMP, type: type || 'video' });
      let notify = '';
      try {
        notify = await liveNotify(uid, type);
      } catch (e) {
        console.error('live notify failed', e);
        notify = 'error';
      }
      return res.status(200).json({ ok: true, notify });
    }

    // host: tell the server my live ended (adds live minutes for this month)
    if (body.action === 'live_end') {
      const run = (await db.ref('reward_live/' + uid).once('value')).val() || {};
      const start = run.start;
      const dayNode = run.type === 'audio' ? 'live_day_audio/' : 'live_day/';
      let minutes = 0;
      if (typeof start === 'number') {
        minutes = Math.max(0, Math.min(24 * 60, Math.round((Date.now() - start) / 60000)));
        await db.ref('live_stats/' + monthKey() + '/' + uid + '/minutes')
          .transaction((cur) => (typeof cur === 'number' ? cur : 0) + minutes);
        await db.ref(dayNode + uid + '/' + dayKey())
          .transaction((cur) => (typeof cur === 'number' ? cur : 0) + minutes);
        await db.ref('reward_live/' + uid).remove();
        // the day counts only when video + audio lives of the day reach the needed time
        const [v, a, need] = await Promise.all([
          db.ref('live_day/' + uid + '/' + dayKey()).once('value'),
          db.ref('live_day_audio/' + uid + '/' + dayKey()).once('value'),
          dayMinutesNeeded(),
        ]);
        const dayTotal = (typeof v.val() === 'number' ? v.val() : 0) + (typeof a.val() === 'number' ? a.val() : 0);
        if (dayTotal >= need) {
          await db.ref('live_stats/' + monthKey() + '/' + uid + '/days/' + dayKey()).set(true);
        }
        // live reward is given automatically when today's lives of this type reach the reward time
        const audio = run.type === 'audio';
        const typeTotal = audio ? (typeof a.val() === 'number' ? a.val() : 0) : (typeof v.val() === 'number' ? v.val() : 0);
        try {
          await autoLiveReward(uid, audio, typeTotal);
        } catch (e) {
          console.error('auto live reward failed', e);
        }
      }
      return res.status(200).json({ ok: true, minutes });
    }

    // host: my numbers this month (for the profile)
    if (body.action === 'my_month') {
      const m = monthKey();
      const [g, st, sc] = await Promise.all([
        db.ref('salary_gifts/' + m + '/' + uid).once('value'),
        db.ref('live_stats/' + m + '/' + uid).once('value'),
        db.ref('host_score/' + uid).once('value'),
      ]);
      const s2 = st.val() || {};
      const score = sc.val() || {};
      let gifts = typeof g.val() === 'number' ? g.val() : 0;
      return res.status(200).json({
        ok: true, month: m, gifts,
        minutes: typeof s2.minutes === 'number' ? s2.minutes : 0,
        days: Object.keys(s2.days || {}).length,
      });
    }

    // host: Live Record page - each day of this month: live minutes, coins, counted or not
    if (body.action === 'my_record') {
      const m = monthKey();
      const today = dayKey();
      const [vSnap, aSnap, cSnap, runSnap, need, rwSnap] = await Promise.all([
        db.ref('live_day/' + uid).once('value'),
        db.ref('live_day_audio/' + uid).once('value'),
        db.ref('gifts_day/' + uid).once('value'),
        db.ref('reward_live/' + uid).once('value'),
        dayMinutesNeeded(),
        db.ref('reward_day/' + uid).orderByKey().startAt(m + '-01').once('value'),
      ]);
      const v = vSnap.val() || {}, au = aSnap.val() || {}, c = cSnap.val() || {};
      const rw = rwSnap.val() || {};
      const run = runSnap.val() || {};
      const nowMin = typeof run.start === 'number' ? Math.max(0, Math.round((Date.now() - run.start) / 60000)) : 0;
      const rows = [];
      let okDays = 0, totalMinutes = 0, monthCoins = 0;
      const last = parseInt(today.slice(8, 10), 10);
      for (let d = last; d >= 1; d--) {
        const key = m + '-' + String(d).padStart(2, '0');
        let minutes = (typeof v[key] === 'number' ? v[key] : 0) + (typeof au[key] === 'number' ? au[key] : 0);
        if (key === today) minutes += nowMin;
        const coins = typeof c[key] === 'number' ? c[key] : 0;
        const ok = minutes > 0 && minutes >= need;
        if (ok) okDays++;
        totalMinutes += minutes;
        monthCoins += coins;
        const reward = typeof rw[key] === 'number' ? rw[key] : 0;
        rows.push({ day: key, minutes, coins, reward, gift: Math.max(0, coins - reward), ok });
      }
      return res.status(200).json({ ok: true, today, need, rows, okDays, totalMinutes, monthCoins, live: nowMin > 0 });
    }

    // host: claim the live reward after live long enough today
    // video and audio rewards are separate: own switch, amount, minutes and daily claim
    if (body.action === 'live_reward') {
      const audio = body.liveType === 'audio';
      const info = await rewardInfo(uid);
      const on = audio ? info.audioRewardOn : info.liveRewardOn;
      const amount = audio ? info.audioRewardAmount : info.liveRewardAmount;
      const need = audio ? info.audioRewardMinutes : info.liveRewardMinutes;
      if (!on || amount <= 0) return res.status(400).json({ error: 'reward off' });
      if (!(await db.ref('hosts/' + uid).once('value')).exists()) return res.status(403).json({ error: 'not a host' });
      if (!(await db.ref('live_hosts/' + uid).once('value')).exists()) return res.status(400).json({ error: 'not live' });
      // today's lives of the same type add up: finished ones + the one running now
      const [runSnap, daySnap] = await Promise.all([
        db.ref('reward_live/' + uid).once('value'),
        db.ref((audio ? 'live_day_audio/' : 'live_day/') + uid + '/' + dayKey()).once('value'),
      ]);
      const run = runSnap.val() || {};
      const sameType = (run.type === 'audio') === audio;
      const doneMin = typeof daySnap.val() === 'number' ? daySnap.val() : 0;
      const nowMin = sameType && typeof run.start === 'number' ? Math.max(0, (Date.now() - run.start) / 60000) : 0;
      const total = doneMin + nowMin;
      if (total < need) {
        const left = Math.max(1, Math.ceil(need - total));
        return res.status(400).json({ error: 'not long enough', minutesLeft: left });
      }
      if (!(await claimToday(uid, audio ? 'live_audio' : 'live'))) return res.status(409).json({ error: 'already claimed' });
      // live reward is host income (like received gifts), not spendable coins
      await db.ref('salary_gifts/' + monthKey() + '/' + uid)
        .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
      await addDayCoins(uid, amount);
      await db.ref('wallets/' + uid + '/earned')
        .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount);
      await db.ref('txlog').push({
        type: audio ? 'reward_live_audio' : 'reward_live', to: uid, amount,
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      await rewardDay(uid, amount, audio);
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, amount, coins });
    }

    // host: apply to an agency with its agency ID
    if (body.action === 'host_apply') {
      const code = String(body.agencyCode || '').trim();
      if (!/^\d{3,12}$/.test(code)) return res.status(400).json({ error: 'bad agency id' });
      const agency = (await db.ref('agencies/' + code).once('value')).val();
      if (!agency) return res.status(404).json({ error: 'agency not found' });
      if ((await db.ref('hosts/' + uid).once('value')).exists()) {
        return res.status(409).json({ error: 'already a host' });
      }
      const wallet = await ensureWallet(uid);
      const oldCode = (await db.ref('host_pending/' + uid).once('value')).val();
      if (oldCode && String(oldCode) !== code) {
        await db.ref('host_requests/' + oldCode + '/' + uid).remove();
      }
      await db.ref('host_requests/' + code + '/' + uid).set({
        name: cleanName(body.name),
        shortId: wallet.shortId,
        type: cleanType(body.hostType),
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      await db.ref('host_pending/' + uid).set(code);
      return res.status(200).json({ ok: true, pendingAgency: code, agencyName: agency.name });
    }

    // host: cancel my waiting request
    if (body.action === 'host_cancel') {
      const code = (await db.ref('host_pending/' + uid).once('value')).val();
      if (code) await db.ref('host_requests/' + code + '/' + uid).remove();
      await db.ref('host_pending/' + uid).remove();
      return res.status(200).json({ ok: true });
    }

    // agency: my agency page (requests + hosts with this month's income)
    if (body.action === 'agency_info') {
      const code = await myAgencyCode(uid);
      if (!code) return res.status(403).json({ error: 'not an agency' });
      const agency = (await db.ref('agencies/' + code).once('value')).val() || {};
      const month = monthKey();

      const reqs = (await db.ref('host_requests/' + code).once('value')).val() || {};
      const requests = Object.keys(reqs).map((k) => ({
        uid: k,
        name: reqs[k].name || 'Guest',
        shortId: reqs[k].shortId || '',
        type: reqs[k].type || 'video',
        ts: reqs[k].ts || 0,
      })).sort((a, b) => a.ts - b.ts);

      const hostIds = Object.keys((await db.ref('agency_hosts/' + code).once('value')).val() || {});
      const hosts = await Promise.all(hostIds.map(async (h) => {
        const [score, liveSnap, shortSnap, name, hostSnap] = await Promise.all([
          db.ref('salary_gifts/' + month + '/' + h).once('value'),
          db.ref('live_hosts/' + h).once('value'),
          db.ref('wallets/' + h + '/shortId').once('value'),
          userName(h),
          db.ref('hosts/' + h).once('value'),
        ]);
        const hv = hostSnap.val() || {};
        return {
          uid: h,
          name,
          shortId: shortSnap.val() || '',
          live: liveSnap.exists(),
          type: hv.type || 'both',
          monthIncome: typeof score.val() === 'number' ? score.val() : 0,
        };
      }));
      hosts.sort((a, b) => b.monthIncome - a.monthIncome);
      const total = hosts.reduce((sum, h) => sum + h.monthIncome, 0);

      return res.status(200).json({
        ok: true,
        agencyCode: code,
        name: agency.name || 'Agency',
        requests,
        hosts,
        monthTotal: total,
      });
    }

    // agency: accept or reject a host request
    if (body.action === 'agency_decide') {
      const code = await myAgencyCode(uid);
      if (!code) return res.status(403).json({ error: 'not an agency' });
      const hostUid = typeof body.hostUid === 'string' ? body.hostUid : '';
      const reqSnap = await db.ref('host_requests/' + code + '/' + hostUid).once('value');
      if (!hostUid || !reqSnap.exists()) return res.status(404).json({ error: 'request not found' });

      const reqType = cleanType((reqSnap.val() || {}).type);
      await db.ref('host_requests/' + code + '/' + hostUid).remove();
      await db.ref('host_pending/' + hostUid).remove();
      const accept = body.accept === true || body.accept === 'true';
      if (accept) {
        await removeHost(hostUid);
        await makeHost(hostUid, code, reqType);
      }
      return res.status(200).json({ ok: true, accepted: accept });
    }

    // agency: remove one of my hosts
    if (body.action === 'agency_remove') {
      const code = await myAgencyCode(uid);
      if (!code) return res.status(403).json({ error: 'not an agency' });
      const hostUid = typeof body.hostUid === 'string' ? body.hostUid : '';
      const inAgency = await db.ref('agency_hosts/' + code + '/' + hostUid).once('value');
      if (!hostUid || !inAgency.exists()) return res.status(404).json({ error: 'host not found' });
      await removeHost(hostUid);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'server error' });
  }
};