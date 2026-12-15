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
const crypto = require('crypto');

// ---------------- server helpers ----------------

function isAdmin(key) {
  const k = process.env.ADMIN_KEY;
  return !!k && typeof key === 'string' && key === k;
}

function isDev(key) {
  const k = process.env.DEV_KEY;
  return !!k && typeof key === 'string' && key === k;
}

async function val(path) {
  return (await db.ref(path).once('value')).val();
}

function num(x) {
  return typeof x === 'number' && isFinite(x) ? x : 0;
}

async function uidFromShortId(shortId) {
  const id = String(shortId || '').trim();
  if (!/^\d{3,12}$/.test(id)) return null;
  return (await val('shortIds/' + id)) || null;
}

async function loadAll() {
  const [wallets, users, hosts, agencies, agencyHosts, resellers, live, requests,
    bans, deviceBans, userDevices, meta, rewardBlock] =
    await Promise.all([
      val('wallets'), val('users'), val('hosts'), val('agencies'),
      val('agency_hosts'), val('resellers'), val('live_hosts'), val('host_requests'),
      val('bans'), val('device_bans'), val('user_devices'), val('user_meta'), val('reward_block'),
    ]);
  return {
    wallets: wallets || {}, users: users || {}, hosts: hosts || {},
    agencies: agencies || {}, agencyHosts: agencyHosts || {},
    resellers: resellers || {}, live: live || {}, requests: requests || {},
    bans: bans || {}, deviceBans: deviceBans || {}, userDevices: userDevices || {}, meta: meta || {},
    rewardBlock: rewardBlock || {},
  };
}

function shortOf(all, uid) {
  return String((all.wallets[uid] || {}).shortId || (all.users[uid] || {}).shortId || '');
}

function nameOf(all, uid) {
  const n = (all.users[uid] || {}).name;
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 30) : 'ATCLIVE User';
}

function agencyOwned(all, uid) {
  for (const code of Object.keys(all.agencies)) {
    if (all.agencies[code] && all.agencies[code].owner === uid) return code;
  }
  return '';
}

function person(all, uid) {
  const w = all.wallets[uid] || {};
  const h = all.hosts[uid];
  return {
    uid,
    shortId: shortOf(all, uid),
    name: nameOf(all, uid),
    coins: num(w.coins),
    earned: num(w.earned),
    spent: num(w.spent),
    host: !!h,
    hostAgency: h && h.agency ? String(h.agency) : '',
    hostType: h ? (h.type || 'both') : '',
    agency: agencyOwned(all, uid),
    agencyName: (all.agencies[agencyOwned(all, uid)] || {}).name || '',
    hostAgencyName: h && h.agency && h.agency !== 'owner' ? ((all.agencies[h.agency] || {}).name || '') : '',
    reseller: all.resellers[uid] === true,
    live: !!all.live[uid],
    idBan: (all.bans[uid] || {}).id === true,
    liveBan: (all.bans[uid] || {}).live === true,
    devices: Object.keys(all.userDevices[uid] || {}).length,
    deviceBan: Object.keys(all.userDevices[uid] || {}).some((d) => all.deviceBans[d] === true),
    firstSeen: (all.meta[uid] || {}).firstSeen || 0,
    lastSeen: (all.meta[uid] || {}).lastSeen || 0,
    rewardBlocked: all.rewardBlock[uid] === true,
  };
}

async function makeHost(hostUid, code, type) {
  await db.ref('hosts/' + hostUid).set({
    agency: code,
    type: type || 'both',
    ts: admin.database.ServerValue.TIMESTAMP,
  });
  if (code !== 'owner') await db.ref('agency_hosts/' + code + '/' + hostUid).set(true);
}

async function removeHost(hostUid) {
  const h = await val('hosts/' + hostUid);
  if (h && h.agency && h.agency !== 'owner') {
    await db.ref('agency_hosts/' + h.agency + '/' + hostUid).remove();
  }
  await db.ref('hosts/' + hostUid).remove();
}

async function changeCoins(uid, amount) {
  let ok = false;
  const tx = await db.ref('wallets/' + uid + '/coins').transaction((cur) => {
    const c = typeof cur === 'number' ? cur : 0;
    if (c + amount < 0) { ok = false; return; }
    ok = true;
    return c + amount;
  });
  return tx.committed && ok;
}

const STAFF_TITLES = ['CEO', 'Manager', 'Country Manager', 'Country Admin', 'Super Admin', 'Admin', 'Reseller', 'CSR', 'Agency', 'Official'];

// recharge history + total (the app's Wallet page and the VIP level use these)
async function noteRecharge(uid, amount, note) {
  if (!uid || !amount) return;
  try {
    const ts = admin.database.ServerValue.TIMESTAMP;
    await db.ref('wlog/' + uid).push({ t: amount > 0 ? 'recharge' : 'removed', a: amount, n: String(note || '').slice(0, 40), ts });
    if (amount > 0) await db.ref('wallets/' + uid + '/recharged').transaction((c) => (typeof c === 'number' ? c : 0) + amount);
  } catch (e) {
    console.error('recharge note failed', e);
  }
}

// month key in Bangladesh time (UTC+6): "2026-11"
function monthKey() {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 7);
}

function cleanPlans(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).map((p) => ({
    target: Math.max(0, parseInt(p && p.target, 10) || 0),
    salary: Math.max(0, parseInt(p && p.salary, 10) || 0),
  })).filter((p) => p.target > 0).sort((x, y) => x.target - y.target);
}

// ---------------- developer controls: rent, locks, limits, features ----------------
//
// dev_config = { ceoName, until, autoStop, ceoLogin, appOff, msg, coinLimit, maxStaff,
//                features: { games, store, rewards, salary, rockets, themes }, gameEdit,
//                ceoSalt, ceoHash, savedUpdate }
// dev_usage/<month>/coins = coins the CEO side added this month
// dev_log = every change made by the CEO side (developer is not logged)

const FEATURES = ['games', 'store', 'rewards', 'salary', 'rockets', 'themes'];
const FEATURE_OF = {
  game_config: 'games', game_save: 'games', game_next: 'games', game_give: 'games',
  store_items: 'store', store_save: 'store', store_delete: 'store', store_give: 'store', store_take: 'store', user_items: 'store',
  rewards: 'rewards', save_reward: 'rewards', set_reward_block: 'rewards',
  salary_plans: 'salary', salary_save: 'salary', salary_summary: 'salary', salary_pay: 'salary', day_minutes_save: 'salary',
  rocket_admin: 'rockets', rocket_save: 'rockets',
  theme_list: 'themes', theme_save: 'themes', theme_delete: 'themes', theme_use: 'themes',
};
const GAME_EDIT = ['game_save', 'game_next', 'game_give'];
const DEV_ONLY = ['app_update', 'save_update'];
const READ_ACTIONS = ['login', 'lookup', 'dashboard', 'users', 'live', 'hosts', 'traders', 'agencies', 'agency_hosts', 'tx',
  'balance', 'live_control', 'pk_config', 'rank_look', 'title_list', 'star_admin', 'vip_admin', 'rocket_admin', 'reports',
  'devices', 'rewards', 'salary_plans', 'salary_summary', 'game_config', 'app_update', 'app_banners', 'theme_list', 'app_icons',
  'store_items', 'gift_list', 'user_items', 'staff_list', 'agency_me', 'reseller_me', 'upload_asset'];
const STOP_MSG = 'ATCLIVE is under maintenance. Please come back later.';

async function devCfg() {
  const c = (await val('dev_config')) || {};
  const f = c.features || {};
  const features = {};
  FEATURES.forEach((k) => { features[k] = f[k] !== false; });
  return {
    ceoName: typeof c.ceoName === 'string' ? c.ceoName : '',
    until: num(c.until), autoStop: c.autoStop !== false, ceoLogin: c.ceoLogin !== false,
    appOff: c.appOff === true, msg: typeof c.msg === 'string' && c.msg ? c.msg : STOP_MSG,
    coinLimit: num(c.coinLimit), maxStaff: num(c.maxStaff), features, gameEdit: c.gameEdit === true,
    ceoSalt: c.ceoSalt || '', ceoHash: c.ceoHash || '', ceoEmail: typeof c.ceoEmail === 'string' ? c.ceoEmail : '',
    savedUpdate: c.savedUpdate || null,
  };
}

function expired(c) { return c.until > 0 && Date.now() > c.until; }

function publicCfg(c) {
  const o = Object.assign({}, c);
  delete o.ceoSalt; delete o.ceoHash; delete o.savedUpdate;
  o.ceoPassCustom = !!c.ceoHash;
  return o;
}

// the app already shows a "must update" box from app_update; a very high version blocks every phone
async function stopApp(c, msg) {
  const text = cleanText(msg, 200) || c.msg || STOP_MSG;
  if (!c.appOff) {
    const cur = await val('app_update');
    await db.ref('dev_config/savedUpdate').set(cur || null);
  }
  await db.ref('dev_config').update({ appOff: true, msg: text });
  await db.ref('app_update').set({
    versionCode: 100000, versionName: 'Maintenance', notes: text, force: true,
    url: 'https://atclive-token-server.vercel.app/api/legal?p=terms', ts: admin.database.ServerValue.TIMESTAMP,
  });
}

async function startApp(c) {
  if (c.savedUpdate) await db.ref('app_update').set(c.savedUpdate);
  else await db.ref('app_update').remove();
  await db.ref('dev_config').update({ appOff: false, savedUpdate: null });
}

async function coinsUsed() {
  return num(await val('dev_usage/' + monthKey() + '/coins'));
}

// coins the CEO side adds count against the monthly limit (0 = no limit)
async function useCoinLimit(who, amount) {
  if (who.role === 'developer' || !(amount > 0)) return true;
  const lim = (who.dev || {}).coinLimit || 0;
  let ok = true;
  await db.ref('dev_usage/' + monthKey() + '/coins').transaction((cur) => {
    const c = typeof cur === 'number' ? cur : 0;
    if (lim > 0 && c + amount > lim) { ok = false; return; }
    ok = true;
    return c + amount;
  });
  return ok;
}

async function staffFull(who) {
  if (who.role === 'developer') return false;
  const max = (who.dev || {}).maxStaff || 0;
  if (!max) return false;
  return Object.keys((await val('staff')) || {}).length >= max;
}

function isCeo(key, c) {
  if (typeof key !== 'string' || !key) return false;
  if (c.ceoHash && c.ceoSalt) {
    const h = hashPass(key, c.ceoSalt);
    return h.length === c.ceoHash.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(c.ceoHash));
  }
  return isAdmin(key);
}

async function devLog(who, body) {
  try {
    await db.ref('dev_log').push({
      role: who.role === 'master' ? 'CEO' : who.role, name: String(who.name || '').slice(0, 40), action: String(body.action || '').slice(0, 40),
      sid: String(body.shortId || '').slice(0, 12), amount: String(body.amount != null ? body.amount : (body.coins != null ? body.coins : '')).slice(0, 15),
      ts: admin.database.ServerValue.TIMESTAMP,
    });
  } catch (e) { console.error('dev log failed', e); }
}

// ---------------- team logins (agency, reseller, sub admin) ----------------
//
// staff/<emailKey> = { role: 'agency'|'reseller'|'subadmin', uid, name, email, phone,
//                      username, agencyCode, perms: {..}, salt, hash, ts }

const PERMS = ['users', 'agencies', 'traders', 'tx', 'rewards', 'store', 'salary', 'titles'];
const PERM_OF = {
  users: 'users', live: 'users', hosts: 'users', balance: 'users', set_ban: 'users',
  set_device_ban: 'users', devices: 'users', set_host: 'users',
  live_control: 'users', live_config_save: 'users', msg_level: 'users', video_call_level: 'users', pk_config: 'users', pk_save: 'users', set_live_perm: 'users',
  reports: 'users', report_done: 'users',
  agencies: 'agencies', agency_hosts: 'agencies', make_agency: 'agencies', remove_agency: 'agencies',
  create_agency_full: 'agencies',
  traders: 'traders', set_reseller: 'traders', create_reseller_full: 'traders',
  tx: 'tx',
  rewards: 'rewards', save_reward: 'rewards', set_reward_block: 'rewards',
  store_items: 'store', store_save: 'store', store_delete: 'store', store_give: 'store',
  store_take: 'store', user_items: 'store', upload_asset: 'store',
  gift_list: 'store', gift_save: 'store', gift_delete: 'store', rocket_admin: 'store', rocket_save: 'store', max_seats: 'users',
  title_list: 'titles', title_save: 'titles', title_remove: 'titles',
  vip_admin: 'store', vip_save: 'store', vip_give: 'store', badge_save: 'store', badge_delete: 'store', badge_give: 'store',
  salary_plans: 'salary', salary_save: 'salary', salary_summary: 'salary', salary_pay: 'salary',
};
const ROLE_ACTIONS = {
  subadmin: ['login', 'lookup', 'dashboard'],
  agency: ['login', 'lookup', 'agency_me', 'agency_decide'],
  reseller: ['login', 'lookup', 'reseller_me', 'reseller_send'],
};

function emailKey(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 80) return '';
  return e.replace(/\./g, ',');
}

function hashPass(password, salt) {
  return crypto.pbkdf2Sync(String(password), salt, 20000, 32, 'sha256').toString('hex');
}

function cleanText(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max || 40) : '';
}

function cleanPerms(p) {
  const out = {};
  PERMS.forEach((k) => { if (p && (p[k] === true || p[k] === 'true')) out[k] = true; });
  return out;
}

async function whoIs(body) {
  const allPerms = cleanPerms(Object.fromEntries(PERMS.map((k) => [k, true])));
  const c = await devCfg();
  if (isDev(body.devKey)) return { role: 'developer', name: 'Developer', perms: allPerms, dev: c };
  // rent ended: the app and every dashboard except the developer stop by themselves
  if (expired(c) && c.autoStop && !c.appOff) await stopApp(c, 'ATCLIVE is closed for now. Please come back later.');
  const locked = !c.ceoLogin || (expired(c) && c.autoStop);
  let who = null;
  const em = String(body.email || '').trim().toLowerCase();
  if (c.ceoEmail && c.ceoHash && em && em === c.ceoEmail) {
    if (!isCeo(body.password, c)) return null;
    who = { role: 'master', name: c.ceoName || 'CEO', perms: allPerms };
  } else if (!c.ceoEmail && isCeo(body.adminKey, c)) who = { role: 'master', name: c.ceoName || 'CEO', perms: allPerms };
  else {
    const key = emailKey(body.email);
    if (!key || typeof body.password !== 'string' || !body.password) return null;
    const st = await val('staff/' + key);
    if (!st || !st.salt || !st.hash) return null;
    const h = hashPass(body.password, st.salt);
    if (h.length !== st.hash.length || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from(st.hash))) return null;
    who = { role: st.role, key, uid: st.uid, name: st.name || '', perms: cleanPerms(st.perms), agencyCode: st.agencyCode || '' };
  }
  if (locked) return { locked: true };
  who.dev = c;
  return who;
}

const ICON_KEYS = ["logo", "nav_home", "nav_live", "nav_golive", "nav_message", "nav_me", "top_search", "top_ranking", "menu_agency", "menu_wallet", "menu_transfer", "menu_rewards", "menu_shop", "menu_analytics", "menu_level", "menu_ranking", "menu_invite", "menu_host", "menu_help", "menu_recharge", "menu_history", "menu_cp", "menu_posts", "menu_game", "live_chat", "live_game", "live_join", "live_gift", "live_more", "live_seats", "live_mini", "room_chat", "room_mic", "room_mic_off", "room_people", "room_gift", "room_youtube", "room_more"];

// only the owner (master dashboard) may create, remove or change coins and money settings
const MASTER_ONLY = ['add_coins', 'set_coins', 'remove_agency', 'salary_save', 'salary_pay', 'day_minutes_save',
  'save_reward', 'set_reward_block', 'app_icons', 'set_app_icon', 'reset_app_icon', 'app_banners', 'save_banners', 'app_update', 'save_update', 'game_config', 'game_save', 'game_next', 'game_give',
  'theme_list', 'theme_save', 'theme_delete', 'theme_use', 'rank_look', 'rank_look_save', 'star_admin', 'star_save'];

function allowed(who, action) {
  if (who.role === 'developer') return true;
  if (String(action || '').indexOf('dev_') === 0) return false;
  if (DEV_ONLY.indexOf(action) >= 0) return false;
  const d = who.dev || { features: {} };
  if (GAME_EDIT.indexOf(action) >= 0 && !d.gameEdit) return false;
  const f = FEATURE_OF[action];
  if (f && d.features[f] === false) return false;
  if (who.role === 'master') return true;
  if (MASTER_ONLY.indexOf(action) >= 0) return false;
  if ((ROLE_ACTIONS[who.role] || []).indexOf(action) >= 0) return true;
  if (who.role === 'subadmin') { const need = PERM_OF[action]; return !!(need && who.perms[need]); }
  return false;
}

async function saveStaff(role, b, extra) {
  const key = emailKey(b.email);
  if (!key) return { error: 'Enter a valid Gmail' };
  if (typeof b.password !== 'string' || b.password.length < 6) return { error: 'Password must be at least 6 characters' };
  const existing = await val('staff/' + key);
  if (existing) return { error: 'This Gmail is already used' };
  const salt = crypto.randomBytes(16).toString('hex');
  await db.ref('staff/' + key).set(Object.assign({
    role, name: cleanText(b.name, 40), email: String(b.email).trim().toLowerCase(),
    phone: cleanText(b.phone, 20), username: cleanText(b.username, 30),
    salt, hash: hashPass(b.password, salt), ts: admin.database.ServerValue.TIMESTAMP,
  }, extra));
  return { ok: true };
}

async function createAgency(ownerUid, name) {
  const existing = await val('agencyOf/' + ownerUid);
  if (existing) return { code: String(existing), already: true };
  const counter = await db.ref('counters/agency').transaction((c) => (c || 20000) + 1);
  const code = String(counter.snapshot.val());
  await db.ref('agencies/' + code).set({
    owner: ownerUid, name: name || 'New Agency', ts: admin.database.ServerValue.TIMESTAMP,
  });
  await db.ref('agencyOf/' + ownerUid).set(code);
  return { code, already: false };
}

// gifts, live minutes and live days of a host this month
function monthStats(all, uid, month, giftsMonth, statsMonth, scores) {
  let g = num((giftsMonth || {})[uid]);
  const sc = (scores || {})[uid];
  // salary uses only gifts counted by the server (host_score can be written by the app)
  const st = (statsMonth || {})[uid] || {};
  return { gifts: g, minutes: num(st.minutes), days: Object.keys(st.days || {}).length };
}

// ---------------- API actions ----------------

async function handle(body, who) {
  const a = body.action;

  if (a === 'login') {
    const d = who.dev || {};
    return { ok: true, role: who.role, name: who.name, perms: who.perms, agencyCode: who.agencyCode || '',
      features: d.features || {}, gameEdit: who.role === 'developer' || d.gameEdit === true };
  }

  // ----- developer only (allowed() blocks dev_ actions for everyone else) -----
  if (a === 'dev_status') {
    const c = who.dev;
    const [used, logSnap, staff, live, users] = await Promise.all([
      coinsUsed(), db.ref('dev_log').limitToLast(150).once('value'), val('staff'), val('live_hosts'), val('shortIds'),
    ]);
    const raw = logSnap.val() || {};
    const log = Object.keys(raw).map((k) => raw[k]).reverse();
    return {
      ok: true, config: publicCfg(c), used, month: monthKey(), log,
      staff: Object.keys(staff || {}).length, live: Object.keys(live || {}).length, users: Object.keys(users || {}).length,
      expired: expired(c),
    };
  }

  if (a === 'dev_save') {
    const b = body.config || {};
    let until = 0;
    if (typeof b.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.until)) until = Date.parse(b.until + 'T23:59:59+06:00');
    else until = parseInt(b.until, 10) || 0;
    const features = {};
    FEATURES.forEach((k) => { features[k] = !(b.features && b.features[k] === false); });
    const lim = Math.max(0, parseInt(b.coinLimit, 10) || 0);
    const maxStaff = Math.max(0, parseInt(b.maxStaff, 10) || 0);
    await db.ref('dev_config').update({
      ceoName: cleanText(b.ceoName, 40), until: until > 0 ? until : 0, autoStop: b.autoStop !== false,
      ceoLogin: b.ceoLogin !== false, coinLimit: lim, maxStaff, features, gameEdit: b.gameEdit === true,
    });
    const c = await devCfg();
    // rent paid again: turn the app back on if it was stopped only because the date passed
    if (c.appOff && !expired(c) && body.restart === true) await startApp(c);
    return { ok: true, config: publicCfg(await devCfg()) };
  }

  if (a === 'dev_app') {
    const c = who.dev;
    if (body.on === false) await stopApp(c, body.msg);
    else await startApp(c);
    return { ok: true, config: publicCfg(await devCfg()) };
  }

  if (a === 'dev_stop_all') {
    await stopApp(who.dev, body.msg);
    await db.ref('dev_config/ceoLogin').set(false);
    return { ok: true, config: publicCfg(await devCfg()) };
  }

  if (a === 'dev_ceo_pass') {
    if (typeof body.password !== 'string' || body.password.length < 6) return { status: 400, error: 'Password must be at least 6 characters' };
    const salt = crypto.randomBytes(16).toString('hex');
    await db.ref('dev_config').update({ ceoSalt: salt, ceoHash: hashPass(body.password, salt) });
    return { ok: true };
  }

  if (a === 'dev_ceo_login') {
    const email = String(body.email || '').trim().toLowerCase();
    const key = emailKey(email);
    if (!key) return { status: 400, error: 'Enter a valid Gmail' };
    if (typeof body.password !== 'string' || body.password.length < 6) return { status: 400, error: 'Password must be at least 6 characters' };
    if (await val('staff/' + key)) return { status: 400, error: 'This Gmail is already used by a staff login' };
    const salt = crypto.randomBytes(16).toString('hex');
    await db.ref('dev_config').update({ ceoEmail: email, ceoSalt: salt, ceoHash: hashPass(body.password, salt) });
    return { ok: true, config: publicCfg(await devCfg()) };
  }

  if (a === 'dev_log_clear_month') {
    await db.ref('dev_usage/' + monthKey()).remove();
    return { ok: true };
  }

  if (a === 'dev_backup') {
    const all = (await db.ref().once('value')).val() || {};
    delete all.assets;
    return { ok: true, when: new Date().toISOString(), data: all };
  }

  if (a === 'lookup') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { ok: true, found: false };
    const all = { wallets: {}, users: {} };
    all.users[uid] = (await val('users/' + uid)) || {};
    all.wallets[uid] = { shortId: body.shortId };
    return { ok: true, found: true, name: nameOf(all, uid) };
  }

  // ----- team logins -----
  if (a === 'staff_list') {
    if (who.role !== 'master' && who.role !== 'developer') return { status: 403, error: 'Owner only' };
    const st = (await val('staff')) || {};
    const list = Object.keys(st).map((k) => ({
      key: k, role: st[k].role, name: st[k].name || '', email: st[k].email || '', phone: st[k].phone || '',
      username: st[k].username || '', agencyCode: st[k].agencyCode || '', perms: cleanPerms(st[k].perms),
      shortId: st[k].shortId || '',
    })).sort((x, y) => x.role.localeCompare(y.role));
    return { ok: true, staff: list };
  }

  if (a === 'create_subadmin') {
    if (who.role !== 'master' && who.role !== 'developer') return { status: 403, error: 'Owner only' };
    if (await staffFull(who)) return { status: 400, error: 'Staff limit reached. Contact the developer.' };
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const r = await saveStaff('subadmin', body, { uid, shortId: String(body.shortId).trim(), perms: cleanPerms(body.perms) });
    return r.error ? { status: 400, error: r.error } : r;
  }

  if (a === 'create_agency_full') {
    if (await staffFull(who)) return { status: 400, error: 'Staff limit reached. Contact the developer.' };
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const name = cleanText(body.agencyName, 30);
    if (!name) return { status: 400, error: 'Enter the agency name' };
    if (!emailKey(body.email)) return { status: 400, error: 'Enter a valid Gmail' };
    if ((await val('staff/' + emailKey(body.email)))) return { status: 400, error: 'This Gmail is already used' };
    const ag = await createAgency(uid, name);
    const r = await saveStaff('agency', Object.assign({}, body, { name }), {
      uid, shortId: String(body.shortId).trim(), agencyCode: ag.code,
    });
    if (r.error) return { status: 400, error: r.error };
    return { ok: true, agencyCode: ag.code, already: ag.already };
  }

  if (a === 'create_reseller_full') {
    if (await staffFull(who)) return { status: 400, error: 'Staff limit reached. Contact the developer.' };
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    if (!cleanText(body.name, 40)) return { status: 400, error: 'Enter the reseller name' };
    const r = await saveStaff('reseller', body, { uid, shortId: String(body.shortId).trim() });
    if (r.error) return { status: 400, error: r.error };
    await db.ref('resellers/' + uid).set(true);
    return { ok: true };
  }

  if (a === 'staff_update') {
    if (who.role !== 'master' && who.role !== 'developer') return { status: 403, error: 'Owner only' };
    const key = String(body.key || '');
    const st = /^[^.#$\[\]/]{3,90}$/.test(key) ? await val('staff/' + key) : null;
    if (!st) return { status: 404, error: 'Login not found' };
    const upd = {};
    if (body.perms) upd.perms = cleanPerms(body.perms);
    if (typeof body.password === 'string' && body.password) {
      if (body.password.length < 6) return { status: 400, error: 'Password must be at least 6 characters' };
      upd.salt = crypto.randomBytes(16).toString('hex');
      upd.hash = hashPass(body.password, upd.salt);
    }
    await db.ref('staff/' + key).update(upd);
    return { ok: true };
  }

  if (a === 'staff_remove') {
    if (who.role !== 'master' && who.role !== 'developer') return { status: 403, error: 'Owner only' };
    const key = String(body.key || '');
    if (!/^[^.#$\[\]/]{3,90}$/.test(key)) return { status: 400, error: 'Bad login' };
    await db.ref('staff/' + key).remove();
    return { ok: true };
  }

  // ----- agency dashboard -----
  if (a === 'agency_me') {
    const code = (who.role === 'master' || who.role === 'developer') ? String(body.agencyCode || '') : who.agencyCode;
    const ag = code ? await val('agencies/' + code) : null;
    if (!ag) return { status: 404, error: 'Agency not found' };
    const month = monthKey();
    const [all, giftsM, statsM, scores, plansRaw, reqs] = await Promise.all([
      loadAll(), val('salary_gifts/' + month), val('live_stats/' + month), val('host_score'),
      val('salary/plans'), val('host_requests/' + code),
    ]);
    const plans = cleanPlans(plansRaw || []);
    const hosts = Object.keys(all.agencyHosts[code] || {}).map((u) => {
      const m = monthStats(all, u, month, giftsM, statsM, scores);
      let next = null, reached = null;
      plans.forEach((p) => { if (m.gifts >= p.target) reached = p; else if (!next) next = p; });
      return {
        shortId: shortOf(all, u), name: nameOf(all, u), live: !!all.live[u],
        gifts: m.gifts, minutes: m.minutes, days: m.days,
        target: next ? next.target : (reached ? reached.target : 0),
        salary: reached ? reached.salary : 0,
      };
    }).sort((x, y) => y.gifts - x.gifts);
    const requests = Object.keys(reqs || {}).map((u) => ({
      uid: u, name: (reqs[u] || {}).name || 'Guest', shortId: (reqs[u] || {}).shortId || '', type: (reqs[u] || {}).type || 'video',
    }));
    return {
      ok: true, agencyCode: code, name: ag.name || 'Agency', month, hosts, requests,
      total: hosts.reduce((t, h) => t + h.gifts, 0),
    };
  }

  if (a === 'agency_decide') {
    const code = who.agencyCode;
    if (!code) return { status: 403, error: 'Not an agency' };
    const hostUid = typeof body.hostUid === 'string' ? body.hostUid : '';
    const req = hostUid ? await val('host_requests/' + code + '/' + hostUid) : null;
    if (!req) return { status: 404, error: 'Request not found' };
    await db.ref('host_requests/' + code + '/' + hostUid).remove();
    await db.ref('host_pending/' + hostUid).remove();
    if (body.accept === true) {
      await removeHost(hostUid);
      await makeHost(hostUid, code, req.type === 'audio' ? 'audio' : req.type === 'both' ? 'both' : 'video');
    }
    return { ok: true };
  }

  // ----- reseller dashboard -----
  if (a === 'reseller_me') {
    const uid = who.uid;
    if (!uid) return { status: 403, error: 'Not a reseller' };
    const all = await loadAll();
    const raw = (await db.ref('txlog').limitToLast(1000).once('value')).val() || {};
    const tx = Object.keys(raw).map((k) => raw[k] || {})
      .filter((t) => t.from === uid || (t.to === uid && (t.type === 'admin_add' || t.type === 'transfer' || t.type === 'admin_remove')))
      .reverse().slice(0, 100).map((t) => ({
        out: t.from === uid,
        type: t.type || '',
        other: t.from === uid ? shortOf(all, t.to) : (t.from ? shortOf(all, t.from) : 'Owner'),
        otherName: t.from === uid ? nameOf(all, t.to) : (t.from ? nameOf(all, t.from) : 'Owner'),
        amount: num(t.amount), ts: t.ts || 0,
      }));
    return { ok: true, me: person(all, uid), isReseller: all.resellers[uid] === true, tx };
  }

  if (a === 'reseller_send') {
    const uid = who.uid;
    if (!uid || (await val('resellers/' + uid)) !== true) return { status: 403, error: 'Not a reseller' };
    const toUid = await uidFromShortId(body.shortId);
    if (!toUid) return { status: 404, error: 'User not found' };
    if (toUid === uid) return { status: 400, error: 'You cannot send to yourself' };
    const amount = parseInt(body.amount, 10);
    if (!(amount >= 1 && amount <= 100000000)) return { status: 400, error: 'Bad amount' };
    if (!(await changeCoins(uid, -amount))) return { status: 400, error: 'Not enough coins' };
    await changeCoins(toUid, amount);
    await db.ref('txlog').push({ type: 'transfer', from: uid, to: toUid, amount, ts: admin.database.ServerValue.TIMESTAMP });
    const fromSid = (await val('wallets/' + uid + '/shortId')) || '';
    await db.ref('wlog/' + uid).push({ t: 'send', a: -amount, n: 'Sent to ID ' + String(body.shortId || ''), ts: admin.database.ServerValue.TIMESTAMP });
    await noteRecharge(toUid, amount, 'Recharge from ID ' + fromSid);
    return { ok: true, coins: num(await val('wallets/' + uid + '/coins')) };
  }

  if (a === 'dashboard') {
    const all = await loadAll();
    const uids = Object.keys(Object.assign({}, all.users, all.wallets));
    let coins = 0, earned = 0, pending = 0;
    for (const u of uids) {
      coins += num((all.wallets[u] || {}).coins);
      earned += num((all.wallets[u] || {}).earned);
    }
    for (const c of Object.keys(all.requests)) pending += Object.keys(all.requests[c] || {}).length;
    const people = uids.map((u) => person(all, u));
    const topContributors = people.filter((p) => p.spent > 0)
      .sort((x, y) => y.spent - x.spent).slice(0, 10);
    const topHosts = people.filter((p) => p.host)
      .sort((x, y) => y.earned - x.earned).slice(0, 10);
    return {
      ok: true,
      stats: {
        users: uids.length,
        live: Object.keys(all.live).length,
        hosts: Object.keys(all.hosts).length,
        agencies: Object.keys(all.agencies).length,
        traders: Object.keys(all.resellers).filter((k) => all.resellers[k] === true).length,
        coins, earned, pending,
      },
      topContributors, topHosts,
      rent: who.role === 'developer' ? null : {
        until: (who.dev || {}).until || 0, coinLimit: (who.dev || {}).coinLimit || 0, used: await coinsUsed(),
      },
    };
  }

  if (a === 'users') {
    const all = await loadAll();
    const uids = Object.keys(Object.assign({}, all.users, all.wallets));
    const list = uids.map((u) => person(all, u))
      .sort((x, y) => Number(y.shortId || 0) - Number(x.shortId || 0));
    return { ok: true, users: list };
  }

  if (a === 'live') {
    const all = await loadAll();
    return { ok: true, users: Object.keys(all.live).map((u) => person(all, u)) };
  }

  if (a === 'hosts') {
    const all = await loadAll();
    const list = Object.keys(all.hosts).map((u) => person(all, u))
      .sort((x, y) => y.earned - x.earned);
    return { ok: true, users: list };
  }

  if (a === 'traders') {
    const all = await loadAll();
    const list = Object.keys(all.resellers).filter((u) => all.resellers[u] === true)
      .map((u) => person(all, u));
    return { ok: true, users: list };
  }

  if (a === 'agencies') {
    const all = await loadAll();
    const list = Object.keys(all.agencies).map((code) => {
      const ag = all.agencies[code] || {};
      const hostIds = Object.keys(all.agencyHosts[code] || {});
      return {
        agencyCode: code,
        name: ag.name || 'Agency',
        ownerId: shortOf(all, ag.owner),
        ownerName: nameOf(all, ag.owner),
        hosts: hostIds.length,
        requests: Object.keys(all.requests[code] || {}).length,
        income: hostIds.reduce((s, h) => s + num((all.wallets[h] || {}).earned), 0),
        ts: ag.ts || 0,
      };
    }).sort((x, y) => Number(x.agencyCode) - Number(y.agencyCode));
    return { ok: true, agencies: list };
  }

  if (a === 'agency_hosts') {
    const all = await loadAll();
    const code = String(body.agencyCode || '');
    const list = Object.keys(all.agencyHosts[code] || {}).map((u) => person(all, u));
    return { ok: true, users: list };
  }

  if (a === 'tx') {
    const all = await loadAll();
    const raw = (await db.ref('txlog').limitToLast(100).once('value')).val() || {};
    const list = Object.keys(raw).map((k) => {
      const t = raw[k] || {};
      return {
        type: t.type || '',
        from: t.from ? shortOf(all, t.from) || 'Owner' : 'Owner',
        to: t.to ? shortOf(all, t.to) : '',
        amount: num(t.amount),
        ts: t.ts || 0,
      };
    }).reverse();
    return { ok: true, tx: list };
  }

  if (a === 'add_coins') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const amount = parseInt(body.amount, 10);
    if (!amount || Math.abs(amount) > 1000000000) return { status: 400, error: 'Bad amount' };
    if (!(await useCoinLimit(who, amount))) return { status: 400, error: 'Monthly coin limit reached. Contact the developer.' };
    if (!(await changeCoins(uid, amount))) return { status: 400, error: 'Not enough coins to remove' };
    await db.ref('txlog').push({
      type: amount > 0 ? 'admin_add' : 'admin_remove',
      to: uid,
      amount: Math.abs(amount),
      ts: admin.database.ServerValue.TIMESTAMP,
    });
    await noteRecharge(uid, amount, amount > 0 ? 'Recharge' : 'Removed by ATCLIVE');
    return { ok: true, coins: num(await val('wallets/' + uid + '/coins')) };
  }

  // owner writes the exact coin number for an ID (0 = clear all coins)
  if (a === 'set_coins') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const target = parseInt(body.coins, 10);
    if (!(target >= 0 && target <= 100000000000)) return { status: 400, error: 'Bad number' };
    const nowCoins = num(await val('wallets/' + uid + '/coins'));
    if (!(await useCoinLimit(who, target - nowCoins))) return { status: 400, error: 'Monthly coin limit reached. Contact the developer.' };
    let before = 0;
    await db.ref('wallets/' + uid + '/coins').transaction((cur) => {
      before = typeof cur === 'number' ? cur : 0;
      return target;
    });
    const diff = target - before;
    if (diff !== 0) {
      await db.ref('txlog').push({
        type: diff > 0 ? 'admin_add' : 'admin_remove', to: uid, amount: Math.abs(diff),
        ts: admin.database.ServerValue.TIMESTAMP,
      });
    }
    if (diff !== 0) await noteRecharge(uid, diff, diff > 0 ? 'Recharge' : 'Removed by ATCLIVE');
    return { ok: true, coins: target, before, diff };
  }

  if (a === 'balance') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const all = await loadAll();
    return { ok: true, user: person(all, uid) };
  }

  if (a === 'set_reseller') {
    if (!body.on && who.role !== 'master' && who.role !== 'developer') return { status: 403, error: 'Only the owner can remove a coin trader' };
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    if (body.on) await db.ref('resellers/' + uid).set(true);
    else await db.ref('resellers/' + uid).remove();
    return { ok: true };
  }

  if (a === 'set_host') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    if (body.on) {
      await makeHost(uid, 'owner', 'both');
      await db.ref('host_pending/' + uid).remove();
    } else {
      await removeHost(uid);
    }
    return { ok: true };
  }

  // ----- live control: audio / video switches + video permission per ID -----
  if (a === 'live_control') {
    const [cfg, perms, all] = await Promise.all([val('live_config'), val('live_perms'), loadAll()]);
    const c = cfg || {};
    const list = Object.keys(perms || {}).filter((u) => perms[u] === true).map((u) => person(all, u));
    return { ok: true, audio: c.audio !== false, video: c.video !== false, videoCallLevel: Number.isInteger(c.videoCallLevel) ? c.videoCallLevel : 5, maxSeats: [2, 4, 6, 9].indexOf(c.maxSeats) >= 0 ? c.maxSeats : 9, notify: c.notify !== false, msgLevel: Number.isInteger(c.msgLevel) ? c.msgLevel : 6, users: list };
  }

  if (a === 'pk_config') {
    return require('./_pk.js').adminConfig(db);
  }
  if (a === 'pk_save') {
    try {
      return { ok: true, config: await require('./_pk.js').adminSave(db, body) };
    } catch (e) { return { status: 400, error: e.message }; }
  }

  // ----- ranking page look: background + TOP 1/2/3 frames (empty = the app's own design) -----
  if (a === 'rank_look') {
    const c = (await val('rank_config')) || {};
    return { ok: true, look: { bg: c.bg || '', f1: c.f1 || '', f2: c.f2 || '', f3: c.f3 || '' } };
  }
  if (a === 'rank_look_save') {
    const l = body.look || {};
    const clean = (v) => (typeof v === 'string' && /^https:\/\//.test(v) ? v.slice(0, 300) : '');
    const look = { bg: clean(l.bg), f1: clean(l.f1), f2: clean(l.f2), f3: clean(l.f3) };
    await db.ref('rank_config').set(look);
    return { ok: true, look };
  }

  // ----- staff titles: master gives any title; a login with the "titles" permission (the CEO) gives the rest -----
  // staff_titles/<uid> = { title, country, by, ts }
  if (a === 'title_list') {
    const [t, all] = await Promise.all([val('staff_titles'), loadAll()]);
    const list = Object.keys(t || {}).map((u) => Object.assign({ title: t[u].title || '', country: t[u].country || '' }, person(all, u)));
    return { ok: true, list, titles: STAFF_TITLES, master: who.role === 'master' || who.role === 'developer' };
  }
  if (a === 'title_save' || a === 'title_remove') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const cur = await val('staff_titles/' + uid);
    const top = (x) => x === 'CEO' || x === 'Manager';
    const boss = who.role === 'master' || who.role === 'developer';
    if (!boss && cur && top(cur.title)) return { status: 403, error: 'Only the owner can change this ID' };
    if (a === 'title_remove') {
      await db.ref('staff_titles/' + uid).remove();
      return { ok: true };
    }
    const title = String(body.title || '');
    if (STAFF_TITLES.indexOf(title) < 0) return { status: 400, error: 'Pick a title' };
    if (!boss && top(title)) return { status: 403, error: 'Only the owner can give CEO or Manager' };
    await db.ref('staff_titles/' + uid).set({
      title, country: cleanText(body.country, 30), by: boss ? 'owner' : String(who.uid || ''),
      ts: admin.database.ServerValue.TIMESTAMP,
    });
    return { ok: true };
  }

  // ----- Star bonus + broadcast limits (master only) -----
  if (a === 'star_admin') {
    const def = [[100000, 5000], [200000, 10000], [300000, 20000], [400000, 30000], [500000, 40000], [600000, 50000], [700000, 60000]];
    const [c, b, all] = await Promise.all([val('star_config'), val('broadcast_config'), loadAll()]);
    const cfg = c || {};
    const steps = Array.isArray(cfg.steps) && cfg.steps.length ? cfg.steps : def.map((x) => ({ need: x[0], bonus: x[1] }));
    const off = Object.keys(cfg.off || {}).map((u) => person(all, u));
    const bc = b || {};
    return { ok: true, on: cfg.on === true, steps, off, giftMin: num(bc.min) || 1000, gameMin: num(bc.gameMin) || 5000 };
  }
  if (a === 'star_save') {
    const list = Array.isArray(body.steps) ? body.steps.slice(0, 30) : [];
    const steps = list.map((x) => ({ need: parseInt(x && x.need, 10) || 0, bonus: parseInt(x && x.bonus, 10) || 0 }))
      .filter((x) => x.need > 0 && x.need <= 100000000000 && x.bonus >= 0 && x.bonus <= 100000000);
    for (let i = 1; i < steps.length; i++) if (steps[i].need <= steps[i - 1].need) return { status: 400, error: 'Each star must need more coins than the one before' };
    const off = {};
    const ids = Array.isArray(body.offIds) ? body.offIds.slice(0, 500) : [];
    for (const sid of ids) { const u = await uidFromShortId(sid); if (u) off[u] = true; }
    await db.ref('star_config').set({ on: body.on === true, steps, off });
    const gm = parseInt(body.giftMin, 10);
    const gg = parseInt(body.gameMin, 10);
    await db.ref('broadcast_config').set({ min: gm > 0 ? gm : 1000, gameMin: gg > 0 ? gg : 5000 });
    return { ok: true };
  }

  // ----- VIP (from total recharge) and badges -----
  // vip_config = { steps: [...], images: { 1: url } }   vip_manual/<uid> = level
  // badge_config/<id> = { name, image }                 user_badges/<uid>/<id> = true
  if (a === 'vip_admin') {
    const def = [200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000, 1000000, 1100000];
    const [cfg, man, badges, ub, all] = await Promise.all([val('vip_config'), val('vip_manual'), val('badge_config'), val('user_badges'), loadAll()]);
    const c = cfg || {};
    const steps = Array.isArray(c.steps) && c.steps.length ? c.steps : def;
    const manual = Object.keys(man || {}).filter((u) => (man[u] | 0) > 0).map((u) => Object.assign({ level: man[u] | 0 }, person(all, u)));
    const bl = Object.keys(badges || {}).map((id) => {
      const who = Object.keys(ub || {}).filter((u) => ub[u] && ub[u][id]).map((u) => person(all, u));
      return { id, name: badges[id].name || '', image: badges[id].image || '', who };
    });
    return { ok: true, steps, images: c.images || {}, manual, badges: bl };
  }
  if (a === 'vip_save') {
    const list = Array.isArray(body.steps) ? body.steps : [];
    const steps = list.slice(0, 20).map((x) => parseInt(x, 10)).filter((x) => x > 0 && x <= 100000000000);
    for (let i = 1; i < steps.length; i++) if (steps[i] <= steps[i - 1]) return { status: 400, error: 'Each VIP must need more coins than the one before' };
    const imgs = {};
    const src = body.images && typeof body.images === 'object' ? body.images : {};
    Object.keys(src).forEach((k) => { if (/^\d{1,2}$/.test(k) && typeof src[k] === 'string' && /^https:\/\//.test(src[k])) imgs[k] = src[k].slice(0, 300); });
    await db.ref('vip_config').set({ steps, images: imgs });
    return { ok: true, steps, images: imgs };
  }
  if (a === 'vip_give') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const level = parseInt(body.level, 10);
    if (!(level >= 0 && level <= 20)) return { status: 400, error: 'Bad VIP level' };
    if (level === 0) await db.ref('vip_manual/' + uid).remove();
    else await db.ref('vip_manual/' + uid).set(level);
    return { ok: true };
  }
  if (a === 'badge_save') {
    const name = String(body.name || '').trim().slice(0, 20);
    if (!name) return { status: 400, error: 'Badge name needed' };
    const image = typeof body.image === 'string' && /^https:\/\//.test(body.image) ? body.image.slice(0, 300) : '';
    let id = String(body.id || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!id) id = db.ref('badge_config').push().key;
    await db.ref('badge_config/' + id).set({ name, image });
    return { ok: true, id };
  }
  if (a === 'badge_delete') {
    const id = String(body.id || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!id) return { status: 400, error: 'Bad badge' };
    await db.ref('badge_config/' + id).remove();
    return { ok: true };
  }
  if (a === 'badge_give') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const id = String(body.id || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!id || !(await val('badge_config/' + id))) return { status: 404, error: 'Badge not found' };
    if (body.on === false) await db.ref('user_badges/' + uid + '/' + id).remove();
    else await db.ref('user_badges/' + uid + '/' + id).set(true);
    return { ok: true };
  }

  // ----- Rocket Box: rules, pictures and the list of rockets -----
  if (a === 'rocket_admin') {
    const def = { on: true, fee: 20, minEach: 10, minTotal: 100, maxCount: 100, notifyMin: 5000, button: '', icon: '', anim: '' };
    const [cfg, snap, all] = await Promise.all([val('rocket_config'), db.ref('rockets').orderByChild('ts').limitToLast(60).once('value'), loadAll()]);
    const raw = snap.val() || {};
    const list = Object.keys(raw).map((id) => {
      const r = raw[id];
      const got = r.got || {};
      const who = Object.keys(got).sort((x, y) => got[y] - got[x]).map((u) => ({ name: person(all, u).name, shortId: person(all, u).shortId, coins: got[u] }));
      return { id, ts: r.ts, from: person(all, r.from), room: r.roomName || '', total: r.total, fee: r.fee, count: r.count, taken: r.taken || 0, refund: r.refund || 0, done: !!r.done, who };
    }).sort((x, y) => y.ts - x.ts);
    return { ok: true, config: Object.assign(def, cfg || {}), list };
  }
  if (a === 'rocket_save') {
    const c = body.config || {};
    const n = (v, lo, hi, d) => { const x = parseInt(v, 10); return x >= lo && x <= hi ? x : d; };
    const url = (v) => (typeof v === 'string' && /^https:\/\//.test(v) ? v.slice(0, 300) : '');
    const cfg = {
      on: c.on !== false, fee: n(c.fee, 0, 90, 20), minEach: n(c.minEach, 1, 100000, 10), minTotal: n(c.minTotal, 1, 100000000, 100),
      maxCount: n(c.maxCount, 1, 500, 100), notifyMin: n(c.notifyMin, 0, 100000000, 5000), button: url(c.button), icon: url(c.icon), anim: url(c.anim),
    };
    await db.ref('rocket_config').set(cfg);
    return { ok: true, config: cfg };
  }

  if (a === 'max_seats') {
    const n = parseInt(body.seats, 10);
    if ([2, 4, 6, 9].indexOf(n) < 0) return { status: 400, error: 'Seats must be 2, 4, 6 or 9' };
    await db.ref('live_config/maxSeats').set(n);
    return { ok: true, seats: n };
  }

  if (a === 'msg_level') {
    const lv = parseInt(body.level, 10);
    if (!(lv >= 1 && lv <= 10)) return { status: 400, error: 'Level must be 1 to 10' };
    await db.ref('live_config/msgLevel').set(lv);
    return { ok: true, level: lv };
  }

  if (a === 'video_call_level') {
    const lv = parseInt(body.level, 10);
    if (!(lv >= 1 && lv <= 10)) return { status: 400, error: 'Level must be 1 to 10' };
    await db.ref('live_config/videoCallLevel').set(lv);
    return { ok: true, level: lv };
  }

  if (a === 'live_config_save') {
    const kind = body.kind === 'video' ? 'video' : body.kind === 'notify' ? 'notify' : 'audio';
    await db.ref('live_config/' + kind).set(body.on === true);
    return { ok: true };
  }

  if (a === 'set_live_perm') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    if (body.on) await db.ref('live_perms/' + uid).set(true);
    else await db.ref('live_perms/' + uid).remove();
    return { ok: true };
  }

  // ---------- reports from the app (Report button) ----------
  if (a === 'reports') {
    const raw = (await db.ref('reports').limitToLast(300).once('value')).val() || {};
    const keys = Object.keys(raw).filter((k) => raw[k] && !raw[k].done).reverse().slice(0, 200);
    const cache = {};
    async function who(u) {
      if (!u) return { name: '', shortId: '' };
      if (!cache[u]) {
        cache[u] = Promise.all([val('users/' + u + '/name'), val('wallets/' + u + '/shortId'), val('bans/' + u)])
          .then(([n, sid, b]) => ({ name: typeof n === 'string' && n.trim() ? n.trim().slice(0, 30) : 'ATCLIVE User', shortId: sid || '', banned: !!(b && b.id) }));
      }
      return cache[u];
    }
    const count = {};
    keys.forEach((k) => { count[raw[k].to] = (count[raw[k].to] || 0) + 1; });
    const list = await Promise.all(keys.map(async (k) => {
      const r = raw[k];
      const [f, t] = await Promise.all([who(r.from), who(r.to)]);
      return { id: k, reason: r.reason || 'other', where: r.where || '', ts: r.ts || 0,
        fromName: f.name, fromId: f.shortId, toName: t.name, toId: t.shortId, toBanned: t.banned, times: count[r.to] || 1 };
    }));
    return { ok: true, reports: list };
  }

  if (a === 'report_done') {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{10,40}$/.test(id)) return { status: 400, error: 'Bad report' };
    await db.ref('reports/' + id + '/done').set(true);
    return { ok: true };
  }

  if (a === 'set_ban') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const kind = body.kind === 'live' ? 'live' : 'id';
    if (body.on) await db.ref('bans/' + uid + '/' + kind).set(true);
    else await db.ref('bans/' + uid + '/' + kind).remove();
    return { ok: true };
  }

  if (a === 'set_device_ban') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const devs = Object.keys((await val('user_devices/' + uid)) || {});
    if (!devs.length) return { status: 400, error: 'No device known for this user yet' };
    for (const d of devs) {
      if (body.on) await db.ref('device_bans/' + d).set(true);
      else await db.ref('device_bans/' + d).remove();
    }
    return { ok: true, devices: devs.length };
  }

  if (a === 'devices') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const all = await loadAll();
    const devs = Object.keys(all.userDevices[uid] || {});
    const list = [];
    for (const d of devs) {
      const accounts = Object.keys((await val('device_users/' + d)) || {}).map((u) => person(all, u));
      list.push({ device: d, banned: all.deviceBans[d] === true, accounts });
    }
    return { ok: true, user: person(all, uid), devices: list };
  }

  if (a === 'rewards') {
    const all = await loadAll();
    const cfg = (await val('rewards/config')) || {};
    const uids = Object.keys(Object.assign({}, all.users, all.wallets));
    const list = uids.map((u) => person(all, u))
      .sort((x, y) => Number(y.shortId || 0) - Number(x.shortId || 0));
    let paid = 0;
    const raw = (await db.ref('txlog').limitToLast(500).once('value')).val() || {};
    Object.keys(raw).forEach((k) => {
      const t = raw[k] || {};
      if (t.type === 'reward_daily' || t.type === 'reward_live' || t.type === 'reward_live_audio') paid += num(t.amount);
    });
    return { ok: true, config: cfg, users: list, paid };
  }

  if (a === 'save_reward') {
    const kind = body.kind === 'live' ? 'live' : body.kind === 'audio' ? 'audio' : 'daily';
    const amount = parseInt(body.amount, 10);
    if (!(amount >= 0 && amount <= 100000000)) return { status: 400, error: 'Bad amount' };
    const data = { on: body.on === true, amount };
    if (kind === 'live' || kind === 'audio') {
      const minutes = parseInt(body.minutes, 10);
      if (!(minutes >= 1 && minutes <= 1440)) return { status: 400, error: 'Bad minutes' };
      data.minutes = minutes;
    }
    await db.ref('rewards/config/' + kind).set(data);
    return { ok: true };
  }

  if (a === 'set_reward_block') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    if (body.on) await db.ref('reward_block/' + uid).set(true);
    else await db.ref('reward_block/' + uid).remove();
    return { ok: true };
  }

  if (a === 'salary_plans') {
    const dm = await val('salary/day_minutes');
    return { ok: true, plans: cleanPlans((await val('salary/plans')) || []), dayMinutes: typeof dm === 'number' ? dm : 60 };
  }

  if (a === 'day_minutes_save') {
    const n = parseInt(body.minutes, 10);
    if (!(n >= 1 && n <= 1440)) return { status: 400, error: 'Enter minutes from 1 to 1440' };
    await db.ref('salary/day_minutes').set(n);
    return { ok: true, dayMinutes: n };
  }

  if (a === 'salary_save') {
    const plans = cleanPlans(body.plans);
    await db.ref('salary/plans').set(plans);
    return { ok: true, plans };
  }

  if (a === 'salary_summary') {
    const now = monthKey();
    const month = /^\d{4}-\d{2}$/.test(String(body.month || '')) ? String(body.month) : now;
    const [all, plansRaw, giftsAll, paid, scores] = await Promise.all([
      loadAll(), val('salary/plans'), val('salary_gifts'), val('salary_paid/' + month), val('host_score'),
    ]);
    const plans = cleanPlans(plansRaw || []);
    const gifts = (giftsAll || {})[month] || {};
    const months = Object.keys(giftsAll || {});
    if (months.indexOf(now) < 0) months.push(now);
    months.sort().reverse();
    const ids = new Set(Object.keys(gifts));
    if (month === now) Object.keys(all.hosts).forEach((u) => ids.add(u));
    const rows = [];
    ids.forEach((u) => {
      let g = num(gifts[u]);
      const sc = (scores || {})[u];
      let plan = null;
      plans.forEach((p) => { if (g >= p.target) plan = p; });
      const h = all.hosts[u];
      rows.push({
        shortId: shortOf(all, u),
        name: nameOf(all, u),
        agency: h ? (h.agency === 'owner' ? 'Direct' : String(h.agency || '')) : '',
        gifts: g,
        target: plan ? plan.target : 0,
        salary: plan ? plan.salary : 0,
        paid: !!(paid || {})[u],
      });
    });
    rows.sort((x, y) => y.gifts - x.gifts);
    return { ok: true, month, months, plans, rows };
  }

  if (a === 'salary_pay') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const month = String(body.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) return { status: 400, error: 'Bad month' };
    const amount = parseInt(body.amount, 10);
    if (!(amount > 0 && amount <= 1000000000)) return { status: 400, error: 'Bad amount' };
    const tx = await db.ref('salary_paid/' + month + '/' + uid).transaction((cur) => {
      if (cur) return;
      return { amount, ts: Date.now() };
    });
    if (!tx.committed) return { status: 409, error: 'Already paid' };
    await changeCoins(uid, amount);
    await db.ref('txlog').push({
      type: 'salary', to: uid, amount, month,
      ts: admin.database.ServerValue.TIMESTAMP,
    });
    return { ok: true };
  }

  // ---------- app icons (owner only): custom pictures for places in the app ----------
  // ---------- banners (owner only): home page and audio room, turn one after another ----------
  // ---------- mini games (free chips) ----------
  if (a === 'game_config') {
    return Object.assign({ ok: true }, await require('./_game.js').adminConfig(db));
  }
  if (a === 'game_save') {
    try {
      const cfg = await require('./_game.js').adminSave(db, body);
      return { ok: true, config: cfg };
    } catch (e) { return { status: 400, error: e.message }; }
  }
  if (a === 'game_give') {
    const target = await uidFromShortId(String(body.shortId || '').trim());
    if (!target) return { status: 404, error: 'User not found' };
    try {
      const chips = await require('./_game.js').adminGiveChips(db, target, body.amount);
      return { ok: true, chips };
    } catch (e) { return { status: 400, error: e.message }; }
  }
  if (a === 'game_next') {
    try {
      const v = await require('./_game.js').adminNext(db, body);
      return { ok: true, next: v };
    } catch (e) { return { status: 400, error: e.message }; }
  }

  if (a === 'app_update') {
    const u = (await val('app_update')) || {};
    return { ok: true, update: u };
  }

  if (a === 'save_update') {
    const code = parseInt(body.versionCode, 10);
    if (!(code >= 1 && code <= 100000)) return { status: 400, error: 'Version number must be 1 or more' };
    const name = String(body.versionName || '').trim().slice(0, 20);
    if (!name) return { status: 400, error: 'Enter a version name, like 1.1' };
    const url = String(body.url || '').trim();
    if (url.indexOf('https://') !== 0 || url.length > 400) return { status: 400, error: 'Download link must start with https://' };
    const notes = String(body.notes || '').trim().slice(0, 200);
    const u = { versionCode: code, versionName: name, url, notes, force: !!body.force, ts: admin.database.ServerValue.TIMESTAMP };
    await db.ref('app_update').set(u);
    return { ok: true, update: u };
  }

  if (a === 'app_banners') {
    const list = (await val('app_banners')) || [];
    return { ok: true, banners: Array.isArray(list) ? list : Object.values(list) };
  }

  if (a === 'save_banners') {
    const list = Array.isArray(body.banners) ? body.banners.slice(0, 8) : [];
    const clean = [];
    for (const b of list) {
      const image = String((b && b.image) || '');
      if (image.indexOf('https://') !== 0 || image.length > 300) continue;
      let link = String((b && b.link) || '').trim();
      if (!(link === '' || link === 'shop' || link === 'rewards' || (link.indexOf('https://') === 0 && link.length <= 300))) {
        return { status: 400, error: 'Web link must start with https://' };
      }
      clean.push({ image, link });
    }
    await db.ref('app_banners').set(clean.length ? clean : null);
    return { ok: true, banners: clean };
  }

  // ----- themes: background picture + icon set, one theme is used by every phone -----
  // app_themes/<id> = { name, bg, dim, icons: { key: url } }, app_theme_active = <id> or none
  if (a === 'theme_list') {
    const [raw, active] = await Promise.all([val('app_themes'), val('app_theme_active')]);
    const list = Object.keys(raw || {}).map((id) => Object.assign({ id }, raw[id]))
      .sort((x, y) => num(x.ts) - num(y.ts));
    return { ok: true, themes: list, active: typeof active === 'string' ? active : '' };
  }

  if (a === 'theme_save') {
    const t = body.theme || {};
    const name = cleanText(t.name, 30);
    if (!name) return { status: 400, error: 'Enter a theme name' };
    const bg = typeof t.bg === 'string' ? t.bg.trim().slice(0, 500) : '';
    if (bg && bg.indexOf('https://') !== 0) return { status: 400, error: 'Background link must start with https://' };
    const dim = Math.max(0, Math.min(80, parseInt(t.dim, 10) || 0));
    const icons = {};
    Object.keys(t.icons || {}).forEach((k) => {
      const u = String(t.icons[k] || '');
      if (ICON_KEYS.indexOf(k) >= 0 && u.indexOf('https://') === 0 && u.length <= 500) icons[k] = u;
    });
    const id = typeof t.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(t.id) ? t.id : db.ref('app_themes').push().key;
    const old = (await val('app_themes/' + id)) || {};
    await db.ref('app_themes/' + id).set({ name, bg, dim, icons, ts: old.ts || Date.now() });
    return { ok: true, id };
  }

  if (a === 'theme_delete') {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { status: 400, error: 'Bad theme' };
    await db.ref('app_themes/' + id).remove();
    if ((await val('app_theme_active')) === id) await db.ref('app_theme_active').remove();
    return { ok: true };
  }

  if (a === 'theme_use') {
    const id = String(body.id || '');
    if (!id) {
      await db.ref('app_theme_active').remove();
      return { ok: true, active: '' };
    }
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !(await val('app_themes/' + id))) return { status: 404, error: 'Theme not found' };
    await db.ref('app_theme_active').set(id);
    return { ok: true, active: id };
  }

  if (a === 'app_icons') {
    return { ok: true, icons: (await val('app_icons')) || {} };
  }

  if (a === 'set_app_icon') {
    const key = String(body.key || '');
    if (ICON_KEYS.indexOf(key) < 0) return { status: 400, error: 'Unknown icon place' };
    const url = String(body.url || '');
    if (url.indexOf('https://') !== 0 || url.length > 300) return { status: 400, error: 'Upload a picture first' };
    await db.ref('app_icons/' + key).set(url);
    return { ok: true };
  }

  if (a === 'reset_app_icon') {
    const key = String(body.key || '');
    if (ICON_KEYS.indexOf(key) < 0) return { status: 400, error: 'Unknown icon place' };
    await db.ref('app_icons/' + key).remove();
    return { ok: true };
  }

  if (a === 'store_items') {
    const items = (await val('store_items')) || {};
    const list = Object.keys(items).map((id) => Object.assign({ id }, items[id]))
      .sort((x, y) => (x.type || '').localeCompare(y.type || '') || num(x.price) - num(y.price));
    return { ok: true, items: list };
  }

  // a picture or SVGA animation uploaded from the Store page; served at /api/asset?k=<key>
  if (a === 'upload_asset') {
    const name = String(body.name || '').toLowerCase();
    const m = name.match(/\.(svga|png|webp|jpg|jpeg|gif)$/);
    if (!m) return { status: 400, error: 'Only .svga, .png, .webp, .jpg or .gif files' };
    const data = typeof body.data === 'string' ? body.data.replace(/^data:[^,]*,/, '') : '';
    if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) return { status: 400, error: 'Empty file' };
    if (data.length > 4000000) return { status: 400, error: 'File is too big (max 3 MB)' };
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const key = db.ref('assets').push().key.replace(/[^A-Za-z0-9_-]/g, '') + '.' + ext;
    await db.ref('assets/' + key.replace('.', '_')).set({ ext, data, ts: admin.database.ServerValue.TIMESTAMP });
    return { ok: true, url: 'https://atclive-token-server.vercel.app/api/asset?k=' + key };
  }

  // ----- gifts: name, price, picture, SVGA animation (app reads gift_config) -----
  if (a === 'gift_list') {
    let raw = (await val('gift_config')) || {};
    if (!Object.keys(raw).length) {
      // first time: start from the 5 old gifts so nothing disappears in the app
      const old = [['\u2764\ufe0f', 'Heart', 10], ['\ud83c\udf39', 'Rose', 20], ['\u2b50', 'Star', 50], ['\ud83c\udf81', 'Gift Box', 100], ['\ud83d\udc51', 'Crown', 200]];
      raw = {};
      old.forEach((g, i) => { raw['g' + i] = { emoji: g[0], name: g[1], price: g[2], icon: '', anim: '', on: true, order: i }; });
      await db.ref('gift_config').set(raw);
    }
    const list = Object.keys(raw).map((id) => Object.assign({ id }, raw[id]))
      .sort((x, y) => num(x.order) - num(y.order) || num(x.price) - num(y.price));
    return { ok: true, gifts: list };
  }

  if (a === 'gift_save') {
    const g = body.gift || {};
    const name = cleanText(g.name, 30);
    const emoji = cleanText(g.emoji, 8);
    const price = parseInt(g.price, 10);
    const icon = typeof g.icon === 'string' ? g.icon.trim().slice(0, 500) : '';
    const anim = typeof g.anim === 'string' ? g.anim.trim().slice(0, 500) : '';
    const order = parseInt(g.order, 10);
    if (!name) return { status: 400, error: 'Enter a gift name' };
    if (!(price >= 1 && price <= 1000000000)) return { status: 400, error: 'Price must be 1 or more' };
    if (icon && !/^https:\/\//.test(icon)) return { status: 400, error: 'Picture link must start with https://' };
    if (anim && !/^https:\/\//.test(anim)) return { status: 400, error: 'Animation link must start with https://' };
    const id = typeof g.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(g.id) ? g.id : db.ref('gift_config').push().key;
    await db.ref('gift_config/' + id).set({
      name, emoji, price, icon, anim, on: g.on !== false, order: Number.isFinite(order) ? order : 999,
      ts: admin.database.ServerValue.TIMESTAMP,
    });
    return { ok: true, id };
  }

  if (a === 'gift_delete') {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { status: 400, error: 'Bad gift' };
    await db.ref('gift_config/' + id).remove();
    return { ok: true };
  }

  if (a === 'store_save') {
    const it = body.item || {};
    const type = ['frame', 'entry', 'vip'].indexOf(it.type) >= 0 ? it.type : 'frame';
    const name = typeof it.name === 'string' ? it.name.trim().slice(0, 40) : '';
    const price = parseInt(it.price, 10);
    const days = parseInt(it.days, 10);
    const image = typeof it.image === 'string' ? it.image.trim().slice(0, 500) : '';
    if (!name) return { status: 400, error: 'Enter a name' };
    if (!(price >= 0 && price <= 1000000000)) return { status: 400, error: 'Bad price' };
    if (!(days >= 1 && days <= 3650)) return { status: 400, error: 'Bad days' };
    if (image && !/^https:\/\//.test(image)) return { status: 400, error: 'Picture link must start with https://' };
    const data = { type, name, price, days, image, active: it.active !== false, ts: admin.database.ServerValue.TIMESTAMP };
    const id = typeof it.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(it.id) ? it.id : db.ref('store_items').push().key;
    await db.ref('store_items/' + id).set(data);
    return { ok: true, id };
  }

  if (a === 'store_delete') {
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { status: 400, error: 'Bad item' };
    await db.ref('store_items/' + id).remove();
    return { ok: true };
  }

  if (a === 'store_give') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const id = String(body.itemId || '');
    const item = /^[A-Za-z0-9_-]{1,40}$/.test(id) ? await val('store_items/' + id) : null;
    if (!item) return { status: 404, error: 'Item not found' };
    const days = parseInt(body.days, 10);
    if (!(days >= 1 && days <= 3650)) return { status: 400, error: 'Bad days' };
    await db.ref('user_items/' + uid + '/' + id).transaction((cur) => {
      const base = cur && cur.expires > Date.now() ? cur.expires : Date.now();
      return { type: item.type || 'frame', expires: base + days * 86400000 };
    });
    if (item.type !== 'vip') await db.ref('user_equipped/' + uid + '/' + (item.type || 'frame')).set(id);
    await db.ref('txlog').push({
      type: 'store_gift', to: uid, amount: 0, item: item.name || id,
      ts: admin.database.ServerValue.TIMESTAMP,
    });
    return { ok: true };
  }

  if (a === 'store_take') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const id = String(body.itemId || '');
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return { status: 400, error: 'Bad item' };
    await db.ref('user_items/' + uid + '/' + id).remove();
    const eq = (await val('user_equipped/' + uid)) || {};
    for (const t of Object.keys(eq)) if (eq[t] === id) await db.ref('user_equipped/' + uid + '/' + t).remove();
    return { ok: true };
  }

  if (a === 'user_items') {
    const uid = await uidFromShortId(body.shortId);
    if (!uid) return { status: 404, error: 'User not found' };
    const [own, items, eq] = await Promise.all([val('user_items/' + uid), val('store_items'), val('user_equipped/' + uid)]);
    const now = Date.now();
    const list = Object.keys(own || {}).filter((id) => own[id] && own[id].expires > now).map((id) => {
      const it = (items || {})[id] || {};
      return { id, name: it.name || 'Removed item', type: it.type || own[id].type, image: it.image || '',
        expires: own[id].expires, equipped: !!eq && eq[it.type] === id };
    });
    return { ok: true, items: list };
  }

  if (a === 'make_agency') {
    const ownerUid = await uidFromShortId(body.shortId);
    if (!ownerUid) return { status: 404, error: 'User not found' };
    const name = cleanText(body.name, 30) || 'New Agency';
    const ag = await createAgency(ownerUid, name);
    return { ok: true, agencyCode: ag.code, name, already: ag.already };
  }

  if (a === 'remove_agency') {
    const code = String(body.agencyCode || '').trim();
    const agency = await val('agencies/' + code);
    if (!agency) return { status: 404, error: 'Agency not found' };
    const hosts = (await val('agency_hosts/' + code)) || {};
    for (const h of Object.keys(hosts)) await db.ref('hosts/' + h).remove();
    const reqs = (await val('host_requests/' + code)) || {};
    for (const r of Object.keys(reqs)) await db.ref('host_pending/' + r).remove();
    await db.ref('agency_hosts/' + code).remove();
    await db.ref('host_requests/' + code).remove();
    await db.ref('agencyOf/' + agency.owner).remove();
    await db.ref('agencies/' + code).remove();
    const st = (await val('staff')) || {};
    for (const k of Object.keys(st)) {
      if (st[k] && st[k].role === 'agency' && st[k].agencyCode === code) await db.ref('staff/' + k).remove();
    }
    return { ok: true };
  }

  return { status: 400, error: 'Unknown action' };
}

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(PAGE);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });
  const body = req.body || {};
  try {
    const who = await whoIs(body);
    if (!who) return res.status(403).json({ error: 'Wrong login' });
    if (who.locked) return res.status(403).json({ error: 'Dashboard is locked. Contact the developer.' });
    if (!allowed(who, body.action)) return res.status(403).json({ error: 'Not allowed' });
    const out = await handle(body, who);
    const status = out.status || 200;
    delete out.status;
    if (status < 300 && who.role !== 'developer' && READ_ACTIONS.indexOf(body.action) < 0) await devLog(who, body);
    return res.status(status).json(out);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
};

// ---------------- admin page ----------------

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ATCLIVE Admin</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{overflow-x:hidden;max-width:100%}
body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f4f5fb;color:#2b2b3a;font-size:14px}
button{font:inherit;cursor:pointer;border:none}
input{font:inherit}
.top{position:sticky;top:0;z-index:5;background:#f4f5fb;display:flex;align-items:center;gap:12px;padding:14px 16px}
.burger{background:none;font-size:22px;color:#2b2b3a;padding:2px 6px}
.title{font-size:17px;font-weight:600}
.top .right{margin-left:auto;border:1px solid #5b4fcf;color:#5b4fcf;border-radius:8px;padding:5px 10px;font-size:12px;background:#fff}
.main{padding:0 14px 40px}
.card{background:#fff;border-radius:16px;padding:16px;margin-bottom:14px;box-shadow:0 2px 10px rgba(40,40,90,.06)}
.card h2{font-size:16px;font-weight:600;display:flex;align-items:center;gap:6px}
.sub{font-size:12px;color:#8a8aa0;margin:2px 0 12px}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.stat{display:flex;align-items:center;gap:10px;border-radius:12px;padding:10px}
.ico{width:40px;height:40px;border-radius:11px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:19px;flex-shrink:0;box-shadow:0 4px 10px rgba(0,0,0,.15)}
.stat b{display:block;font-size:19px}
.stat span{font-size:12px;color:#6b6b80}
.badge{margin-left:auto;font-size:11px;border-radius:6px;padding:2px 7px;font-weight:500}
.rank{display:flex;align-items:center;gap:10px;padding:8px;border-radius:12px;margin-bottom:6px;background:#f7f7fb}
.rank.r1{background:#fff7e0}.rank.r2{background:#f1f2f6}.rank.r3{background:#fbeee6}
.medal{width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;color:#fff;background:#c9c9d6;flex-shrink:0}
.r1 .medal{background:#f5b301}.r2 .medal{background:#9aa0b0}.r3 .medal{background:#c47a45}
.av{width:36px;height:36px;border-radius:50%;background:linear-gradient(135deg,#8f7cf7,#5b4fcf);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:600;flex-shrink:0}
.who{flex:1;min-width:0}
.who div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.who small{color:#8a8aa0;font-size:12px}
.amt{font-weight:600;font-size:13px;white-space:nowrap}
.tag{display:inline-block;font-size:10px;border-radius:4px;padding:1px 5px;margin-left:4px;background:#e3f6f2;color:#0d7a62}
.tag.p{background:#eeedfe;color:#4a3fb0}.tag.o{background:#fff1dc;color:#9a5b00}.tag.r{background:#fde8e8;color:#c0392b}
.empty{text-align:center;color:#9a9ab0;padding:24px 0;font-size:13px}
.side-bg{position:fixed;inset:0;background:rgba(30,30,50,.45);z-index:20;display:none}
.side{position:fixed;top:0;left:0;bottom:0;width:270px;max-width:85vw;background:#fff;z-index:21;transform:translateX(-100%);transition:transform .2s;overflow-y:auto;padding:12px}
.open .side{transform:none}.open .side-bg{display:block}
.brand{display:flex;align-items:center;gap:10px;font-size:18px;font-weight:700;padding:8px 6px 16px}
.logo{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#8f7cf7,#5b4fcf);color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px}
.mi{display:flex;align-items:center;justify-content:space-between;width:100%;background:none;text-align:left;padding:11px 12px;border-radius:10px;font-size:14px;color:#2b2b3a;margin-bottom:2px}
.mi.on{background:#5b4fcf;color:#fff;box-shadow:0 4px 12px rgba(91,79,207,.35)}
.mi.grp.openg{background:#f1f1f7}
.subm{display:none;padding:2px 0 6px}
.subm.show{display:block}
.si{display:block;width:100%;background:none;text-align:left;padding:9px 12px 9px 30px;font-size:13px;color:#4a4a5e;border-radius:10px;margin-bottom:2px}
.si:before{content:"\\2022";margin-right:10px}
.si.on{background:#5b4fcf;color:#fff}
.bar{display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap}
.bar input{flex:1;min-width:140px;border:1px solid #dcdce8;border-radius:10px;padding:9px 12px;background:#fff}
.btn{background:#5b4fcf;color:#fff;border-radius:10px;padding:9px 14px;font-size:13px;font-weight:500}
.btn.g{background:#1d9e75}.btn.r{background:#d64545}.btn.l{background:#eeedfe;color:#4a3fb0}
.sm{font-size:12px;padding:6px 10px;border-radius:8px}
.tbl{width:100%;border-collapse:collapse;font-size:13px}
.wrap{overflow-x:auto}
.tbl th{text-align:left;font-size:11px;color:#8a8aa0;font-weight:600;text-transform:uppercase;padding:8px 6px;border-bottom:1px solid #eee;white-space:nowrap}
.tbl td{padding:10px 6px;border-bottom:1px solid #f2f2f6;vertical-align:middle;white-space:nowrap}
.acts{display:flex;gap:6px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:#ccc}
.dot.on{background:#e53950}
.form label{display:block;font-size:12px;color:#6b6b80;margin:10px 0 4px}
.form input{width:100%;border:1px solid #dcdce8;border-radius:10px;padding:10px 12px}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:14px}
.login{max-width:360px;margin:16vh auto 0;padding:0 18px}
.login .card{padding:24px}
.login h1{font-size:20px;margin:12px 0 4px}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#2b2b3a;color:#fff;padding:10px 16px;border-radius:10px;font-size:13px;z-index:50;display:none;max-width:90%}
.mbg{position:fixed;inset:0;background:rgba(30,30,50,.5);z-index:60;display:flex;align-items:center;justify-content:center;padding:20px}
.mbox{background:#fff;border-radius:16px;padding:20px;width:100%;max-width:340px}
.mbox h3{font-size:16px;margin-bottom:12px}
.mbox input{width:100%;border:1px solid #dcdce8;border-radius:10px;padding:10px 12px;margin-bottom:14px}
.sw{position:relative;display:inline-block;width:38px;height:22px}
.sw input{opacity:0;width:0;height:0}
.sw span{position:absolute;inset:0;background:#d5d5e0;border-radius:22px;transition:.2s}
.sw span:before{content:'';position:absolute;width:16px;height:16px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}
.sw input:checked+span{background:#e53950}
.sw input:checked+span:before{transform:translateX(16px)}
.st-on{background:#e3f6f2;color:#0d7a62}.st-off{background:#fde8e8;color:#c0392b}.st-live{background:#e53950;color:#fff}
.pill{font-size:11px;border-radius:6px;padding:2px 8px;font-weight:600}
.idname{font-size:12px;margin-top:4px;min-height:14px}
.load{text-align:center;color:#9a9ab0;padding:30px 0}
</style>
</head>
<body>
<div id="app"></div>
<div class="toast" id="toast"></div>
<script>
var AUTH = null, ME = { role: '', perms: {} };
try { AUTH = JSON.parse(sessionStorage.getItem('atcAuth') || 'null'); } catch (e) {}
var PAGE_NAME = 'dashboard';
var OPEN_GROUP = 'users';

var MENU_ALL = [
  { id: 'dashboard', label: 'Dashboard', icon: '&#9638;' },
  { id: 'users', label: 'User Management', items: [
    ['titles', 'Staff & Titles', 'titles'], ['users', 'Users', 'users'], ['live', 'Live', 'users'], ['livecontrol', 'Live Control', 'users'], ['reports', 'Reports', 'users'], ['hosts', 'Hosts', 'users'], ['agencies', 'Agencies', 'agencies'], ['traders', 'Coin Traders', 'traders']
  ] },
  { id: 'engage', label: 'Engagement', items: [['rewards', 'Rewards', 'rewards'], ['store', 'Store', 'store'], ['gifts', 'Gifts', 'store'], ['rockets', 'Rocket Box', 'store'], ['vipbadge', 'VIP & Badges', 'store'], ['starbonus', 'Star Bonus', 'master']] },
  { id: 'finance', label: 'Finance', items: [['coins', 'Edit Coins', 'master'], ['tx', 'Transactions', 'tx'], ['plans', 'Salary Plan', 'salary'], ['salary', 'Salary Summary', 'salary']] },
  { id: 'system', label: 'System', items: [['icons', 'App Icons', 'master'], ['banners', 'Banners', 'master'], ['appupdate', 'App Update', 'master'], ['themes', 'Themes', 'master'], ['games', 'Game Control', 'master'], ['team', 'Team Logins', 'master'], ['logout', 'Logout']] }
];
var MENU = MENU_ALL;
var TITLES = { dashboard: 'Dashboard', users: 'Users', live: 'Live', hosts: 'Hosts', agencies: 'Agencies',
  traders: 'Coin Traders', rewards: 'Rewards', store: 'Store', plans: 'Salary Plan', salary: 'Salary Summary', coins: 'Edit Coins', tx: 'Transactions',
  team: 'Team Logins', icons: 'App Icons', banners: 'Banners', appupdate: 'App Update', games: 'Game Control', myagency: 'My Agency', mycoins: 'My Coins', livecontrol: 'Live Control', reports: 'Reports', gifts: 'Gifts', themes: 'Themes', rockets: 'Rocket Box', vipbadge: 'VIP & Badges', titles: 'Staff & Titles', starbonus: 'Star Bonus' };
function buildMenu() {
  if (ME.role === 'agency') { MENU = [{ id: 'myagency', label: 'My Agency', icon: '&#127970;' }, { id: 'logout', label: 'Logout', icon: '&#10162;' }]; return 'myagency'; }
  if (ME.role === 'reseller') { MENU = [{ id: 'mycoins', label: 'My Coins', icon: '&#129689;' }, { id: 'logout', label: 'Logout', icon: '&#10162;' }]; return 'mycoins'; }
  var can = function (perm) { return !perm || (perm === 'master' ? ME.role === 'master' : ME.role === 'master' || !!ME.perms[perm]); };
  var PAGE_FEATURE = { games: 'games', store: 'store', rewards: 'rewards', plans: 'salary', salary: 'salary', rockets: 'rockets', themes: 'themes' };
  var featOn = function (page) { var f = PAGE_FEATURE[page]; return ME.dev || !f || (ME.features || {})[f] !== false; };
  MENU = [];
  MENU_ALL.forEach(function (m) {
    if (!m.items) { MENU.push(m); return; }
    var items = m.items.filter(function (it) { return can(it[2]) && featOn(it[0]) && (it[0] !== 'appupdate' || ME.dev); });
    if (items.length) MENU.push({ id: m.id, label: m.label, items: items });
  });
  return 'dashboard';
}

function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmt(n) { return Math.round(Number(n) || 0).toLocaleString('en-US'); }
function initials(n) { n = String(n || '?').trim(); return esc(n.charAt(0).toUpperCase() || '?'); }
function toast(msg) {
  var t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(window._tt); window._tt = setTimeout(function () { t.style.display = 'none'; }, 2600);
}
var ASK_CB = null;
function ask(title, placeholder, cb) {
  closeAsk();
  var d = document.createElement('div');
  d.className = 'mbg'; d.id = 'mbg';
  d.innerHTML = '<div class="mbox"><h3>' + esc(title) + '</h3>' +
    (placeholder ? '<input id="mval" placeholder="' + esc(placeholder) + '">' : '') +
    '<div class="row2" style="margin-top:0"><button class="btn l" onclick="closeAsk()">Cancel</button>' +
    '<button class="btn" onclick="okAsk()">OK</button></div></div>';
  document.body.appendChild(d);
  ASK_CB = cb;
  if ($('mval')) $('mval').focus();
}
function closeAsk() { var d = $('mbg'); if (d) d.remove(); }
function okAsk() {
  var v = $('mval') ? $('mval').value.trim() : true;
  if ($('mval') && !v) { toast('Enter a value'); return; }
  var cb = ASK_CB; closeAsk(); if (cb) cb(v);
}
function when(ts) {
  if (!ts) return '';
  var d = new Date(ts);
  return d.toLocaleDateString('en-GB') + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function api(action, data) {
  var body = data || {};
  body.action = action;
  if (AUTH) { if (AUTH.devKey) body.devKey = AUTH.devKey; else if (AUTH.adminKey) body.adminKey = AUTH.adminKey; else { body.email = AUTH.email; body.password = AUTH.password; } }
  return fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 403 && j.error === 'Wrong login') { logout(); throw new Error('Wrong Gmail or password'); }
        if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
        return j;
      });
    });
}

// ---------- login ----------
function showLogin() {
  $('app').innerHTML =
    '<div class="login"><div class="card">' +
    '<div class="logo" style="width:44px;height:44px;font-size:15px">AT</div>' +
    '<h1>ATCLIVE Login</h1><div class="sub">Enter your Gmail and password</div>' +
    '<div class="form"><input id="em" type="email" placeholder="Gmail" autocomplete="username" style="margin-bottom:8px">' +
    '<input id="pw" type="password" placeholder="Password" autocomplete="current-password"></div>' +
    '<button class="btn" style="width:100%;margin-top:14px;padding:11px" onclick="doLogin()">Log in</button>' +
    '</div></div>';
  $('pw').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
}
function doLogin() {
  var v = $('pw').value.trim(), em = $('em').value.trim();
  if (!v) { toast('Enter the password'); return; }
  AUTH = em ? { email: em, password: v } : { adminKey: v };
  startSession(true);
}
function startSession(save) {
  api('login').then(function (d) {
    ME = { role: d.role === 'developer' ? 'master' : d.role, dev: d.role === 'developer', name: d.name, perms: d.perms || {},
      agencyCode: d.agencyCode || '', features: d.features || {}, gameEdit: !!d.gameEdit };
    if (save) { try { sessionStorage.setItem('atcAuth', JSON.stringify(AUTH)); } catch (e) {} }
    PAGE_NAME = buildMenu();
    showShell();
  }).catch(function (e) { AUTH = null; try { sessionStorage.removeItem('atcAuth'); } catch (x) {} showLogin(); toast(e.message); });
}
function logout() {
  AUTH = null; ME = { role: '', perms: {} };
  try { sessionStorage.removeItem('atcAuth'); } catch (e) {}
  showLogin();
}

// ---------- shell ----------
function showShell() {
  $('app').innerHTML =
    '<div id="shell"><div class="side-bg" onclick="menu(false)"></div><div class="side" id="side"></div>' +
    '<div class="top"><button class="burger" onclick="menu(true)">&#9776;</button>' +
    '<div class="title" id="ptitle"></div><button class="right" onclick="go(PAGE_NAME)">&#8635; Refresh</button></div>' +
    '<div class="main" id="main"></div></div>';
  drawMenu();
  go(PAGE_NAME);
}
function menu(open) { $('shell').className = open ? 'open' : ''; }
function drawMenu() {
  var roleName = ME.dev ? 'Developer' : { master: 'CEO', subadmin: 'Sub Admin', agency: 'Agency', reseller: 'Reseller' }[ME.role] || '';
  var h = '<div class="brand"><div class="logo">AT</div><div>ATCLIVE<div style="font-size:11px;font-weight:400;color:#8a8aa0">' + esc(ME.name || '') + ' &middot; ' + roleName + '</div></div></div>';
  MENU.forEach(function (m) {
    if (!m.items) {
      h += '<button class="mi' + (PAGE_NAME === m.id ? ' on' : '') + '" onclick="go(&quot;' + m.id + '&quot;)"><span>' + m.icon + '&nbsp; ' + m.label + '</span></button>';
      return;
    }
    var open = OPEN_GROUP === m.id;
    h += '<button class="mi grp' + (open ? ' openg' : '') + '" onclick="toggleGroup(&quot;' + m.id + '&quot;)"><span>' + m.label + '</span><span>' + (open ? '&#8964;' : '&#8250;') + '</span></button>';
    h += '<div class="subm' + (open ? ' show' : '') + '">';
    m.items.forEach(function (it) {
      h += '<button class="si' + (PAGE_NAME === it[0] ? ' on' : '') + '" onclick="go(&quot;' + it[0] + '&quot;)">' + it[1] + '</button>';
    });
    h += '</div>';
  });
  $('side').innerHTML = h;
}
function toggleGroup(id) { OPEN_GROUP = OPEN_GROUP === id ? '' : id; drawMenu(); }

function go(page) {
  if (page === 'logout') {
    ask('Log out of the admin panel?', '', logout);
    return;
  }
  PAGE_NAME = page;
  drawMenu(); menu(false);
  $('ptitle').textContent = TITLES[page] || '';
  $('main').innerHTML = '<div class="load">Loading...</div>';
  var f = { dashboard: pDashboard, users: pUsers, live: pLive, hosts: pHosts, agencies: pAgencies,
    traders: pTraders, rewards: pRewards, store: pStore, plans: pPlans, salary: pSalary, coins: pCoins, tx: pTx,
    team: pTeam, icons: pIcons, banners: pBanners, appupdate: pAppUpdate, games: pGames, myagency: pMyAgency, mycoins: pMyCoins, livecontrol: pLiveControl, reports: pReports, gifts: pGifts, themes: pThemes, rockets: pRockets, vipbadge: pVipBadge, titles: pTitles, starbonus: pStar }[page];
  if (!f) { $('main').innerHTML = '<div class="card empty">Page not found</div>'; return; }
  f().catch(function (e) { $('main').innerHTML = '<div class="card empty">' + esc(e.message) + '</div>'; });
}

// ---------- dashboard ----------
var STATS = [
  ['users', 'Total Users', '&#128101;', '#7b6cf6,#5b4fcf', '#f1efff'],
  ['live', 'Live Now', '&#128308;', '#ff7a9c,#e53950', '#fff0f3'],
  ['hosts', 'Total Hosts', '&#127908;', '#4fc3f7,#1e88e5', '#ebf6ff'],
  ['agencies', 'Total Agencies', '&#127970;', '#34d399,#0f9b6e', '#e8f9f2'],
  ['traders', 'Coin Traders', '&#128176;', '#ffb547,#f07b16', '#fff5e8'],
  ['pending', 'Host Requests', '&#128221;', '#c084fc,#9333ea', '#f7efff'],
  ['coins', 'Coins in App', '&#129689;', '#facc15,#d4a00a', '#fffbe6'],
  ['earned', 'Host Earnings', '&#128142;', '#2dd4bf,#0d9488', '#e7faf7']
];
function pDashboard() {
  return api('dashboard').then(function (d) {
    var h = '<div class="card"><h2>Statistics Overview</h2><div class="sub">Key metrics at a glance</div><div class="stats">';
    STATS.forEach(function (s) {
      h += '<div class="stat" style="background:' + s[4] + '"><div class="ico" style="background:linear-gradient(135deg,' + s[3] + ')">' + s[2] + '</div>' +
        '<div><b>' + fmt(d.stats[s[0]]) + '</b><span>' + s[1] + '</span></div></div>';
    });
    h += '</div></div>';
    if (d.rent && !ME.dev) {
      var left = d.rent.until ? Math.ceil((d.rent.until - Date.now()) / 86400000) : null;
      h += '<div class="card"><h2>&#128273; Your plan</h2><div class="stats">' +
        (left !== null ? '<div class="stat" style="background:' + (left <= 5 ? '#fde8e8' : '#fff5e8') + '"><div class="ico" style="background:linear-gradient(135deg,#ffb547,#f07b16)">&#128197;</div><div><b>' + Math.max(0, left) + ' days</b><span>Rent ends ' + esc(new Date(d.rent.until).toLocaleDateString('en-GB')) + '</span></div></div>' : '') +
        (d.rent.coinLimit ? '<div class="stat" style="background:#fffbe6"><div class="ico" style="background:linear-gradient(135deg,#facc15,#d4a00a)">&#129689;</div><div><b>' + fmt(Math.max(0, d.rent.coinLimit - d.rent.used)) + '</b><span>Coins left this month</span></div></div>' : '') +
        '</div></div>';
    }
    h += rankCard('&#127941; Top Contributors', d.topContributors, 'users', '#fff1dc', '#9a5b00', function (p) { return '&#128142; ' + fmt(p.spent); }, 'No gifts sent yet');
    h += rankCard('&#127919; Top Hosts', d.topHosts, 'hosts', '#e3f1ff', '#1565c0', function (p) { return '&#129689; ' + fmt(p.earned); }, 'No hosts yet');
    $('main').innerHTML = h;
  });
}
function rankCard(title, list, word, bg, fg, value, emptyText) {
  var h = '<div class="card"><h2>' + title + '<span class="badge" style="background:' + bg + ';color:' + fg + '">' + list.length + ' ' + word + '</span></h2><div style="height:10px"></div>';
  if (!list.length) return h + '<div class="empty">' + emptyText + '</div></div>';
  list.forEach(function (p, i) {
    var cls = i < 3 ? ' r' + (i + 1) : '';
    var tag = p.hostAgency && p.hostAgency !== 'owner' ? '<span class="tag">AG-' + esc(p.hostAgency) + '</span>' : '';
    h += '<div class="rank' + cls + '"><div class="medal">' + (i < 3 ? '&#9733;' : (i + 1)) + '</div><div class="av">' + initials(p.name) + '</div>' +
      '<div class="who"><div>' + esc(p.name) + '</div><small>' + esc(p.shortId) + '</small>' + tag + '</div>' +
      '<div class="amt" style="color:#d18a00">' + value(p) + '</div></div>';
  });
  return h + '</div>';
}

// ---------- people tables ----------
var LIST = [];
function roleTags(p) {
  var t = '';
  if (p.live) t += '<span class="tag r">LIVE</span>';
  if (p.host) t += '<span class="tag">Host &middot; ' + (p.hostAgency === 'owner' ? 'Direct' : esc(p.hostAgencyName || 'Agency') + ' ' + esc(p.hostAgency)) + '</span>';
  if (p.agency) t += '<span class="tag p">Agency owner &middot; ' + esc(p.agencyName || 'Agency') + ' ' + esc(p.agency) + '</span>';
  if (p.reseller) t += '<span class="tag o">Trader</span>';
  return t;
}
function userRow(p, mode) {
  var master = ME.role === 'master';
  var acts = master ? '<button class="btn g sm" onclick="coinsFor(&quot;' + esc(p.shortId) + '&quot;)">Coins</button>' : '';
  if ((mode === 'users' || mode === 'traders') && (master || !p.reseller)) {
    acts += '<button class="btn ' + (p.reseller ? 'r' : 'l') + ' sm" onclick="setFlag(&quot;set_reseller&quot;,&quot;' + esc(p.shortId) + '&quot;,' + !p.reseller + ')">' + (p.reseller ? 'Remove trader' : 'Make trader') + '</button>';
  }
  if (mode === 'users' || mode === 'hosts') {
    acts += '<button class="btn ' + (p.host ? 'r' : 'l') + ' sm" onclick="setFlag(&quot;set_host&quot;,&quot;' + esc(p.shortId) + '&quot;,' + !p.host + ')">' + (p.host ? 'Remove host' : 'Make host') + '</button>';
  }
  var extra = mode === 'hosts'
    ? '<td>' + (p.hostAgency === 'owner' ? 'Direct' : 'AG-' + esc(p.hostAgency)) + '</td><td>' + esc(p.hostType) + '</td><td>&#128142; ' + fmt(p.earned) + '</td>'
    : '<td>&#129689; ' + fmt(p.coins) + '</td><td>&#128142; ' + fmt(p.earned) + '</td>';
  return '<tr><td><div style="display:flex;align-items:center;gap:8px"><div class="av" style="width:30px;height:30px;font-size:12px">' + initials(p.name) + '</div>' +
    '<div><div>' + esc(p.name) + roleTags(p) + '</div><small style="color:#8a8aa0">ID ' + esc(p.shortId) + '</small></div></div></td>' +
    extra + '<td><div class="acts">' + acts + '</div></td></tr>';
}
function sw(checked, call) {
  return '<label class="sw"><input type="checkbox"' + (checked ? ' checked' : '') + ' onchange="' + call + '"><span></span></label>';
}
function statusPill(p) {
  if (p.idBan || p.deviceBan) return '<span class="pill st-off">Banned</span>';
  if (p.live) return '<span class="pill st-live">Live</span>';
  var on = p.lastSeen && Date.now() - p.lastSeen < 10 * 60 * 1000;
  return on ? '<span class="pill st-on">Online</span>' : '<span class="pill st-off">Offline</span>';
}
function bigUserRow(p) {
  var id = esc(p.shortId);
  var q = '&quot;';
  return '<tr><td><div style="display:flex;align-items:center;gap:8px"><div class="av" style="width:30px;height:30px;font-size:12px">' + initials(p.name) + '</div>' +
    '<div><div>' + esc(p.name) + roleTags(p) + '</div><small style="color:#8a8aa0">ID ' + id + '</small></div></div></td>' +
    '<td>' + statusPill(p) + '</td>' +
    '<td>' + sw(p.idBan, 'banFlag(' + q + 'set_ban' + q + ',' + q + id + q + ',' + q + 'id' + q + ',this)') + '</td>' +
    '<td>' + sw(p.liveBan, 'banFlag(' + q + 'set_ban' + q + ',' + q + id + q + ',' + q + 'live' + q + ',this)') + '</td>' +
    '<td>' + sw(p.deviceBan, 'banFlag(' + q + 'set_device_ban' + q + ',' + q + id + q + ',' + q + q + ',this)') + '</td>' +
    '<td><button class="btn l sm" onclick="showDevices(' + q + id + q + ')">&#128241; ' + p.devices + '</button></td>' +
    '<td>&#129689; ' + fmt(p.coins) + '</td><td>&#128142; ' + fmt(p.earned) + '</td>' +
    '<td>' + esc(when(p.firstSeen)) + '</td>' +
    '<td><div class="acts">' + (ME.role === 'master' ? '<button class="btn g sm" onclick="coinsFor(' + q + id + q + ')">Coins</button>' : '') +
    (ME.role === 'master' || !p.reseller ? '<button class="btn ' + (p.reseller ? 'r' : 'l') + ' sm" onclick="setFlag(' + q + 'set_reseller' + q + ',' + q + id + q + ',' + !p.reseller + ')">' + (p.reseller ? 'Remove trader' : 'Make trader') + '</button>' : '') +
    '<button class="btn ' + (p.host ? 'r' : 'l') + ' sm" onclick="setFlag(' + q + 'set_host' + q + ',' + q + id + q + ',' + !p.host + ')">' + (p.host ? 'Remove host' : 'Make host') + '</button></div></td></tr>';
}
function banFlag(action, shortId, kind, el) {
  var on = el.checked;
  api(action, { shortId: shortId, kind: kind, on: on }).then(function () {
    toast(on ? 'Banned' : 'Unbanned'); go(PAGE_NAME);
  }).catch(function (e) { el.checked = !on; toast(e.message); });
}
function showDevices(shortId) {
  api('devices', { shortId: shortId }).then(function (d) {
    var h = '<div class="mbox" style="max-height:80vh;overflow-y:auto"><h3>Devices of ID ' + esc(shortId) + '</h3>';
    if (!d.devices.length) h += '<div class="empty">No device known yet. It appears after this user opens the new app version.</div>';
    d.devices.forEach(function (dv, i) {
      h += '<div style="margin-bottom:12px"><div style="font-size:12px;color:#8a8aa0;margin-bottom:6px">Device ' + (i + 1) + ' &middot; ' + esc(dv.device.slice(0, 12)) + (dv.banned ? ' <span class="pill st-off">Banned</span>' : '') + '</div>';
      h += '<div style="font-size:13px;margin-bottom:6px">' + dv.accounts.length + ' account(s) on this device</div>';
      dv.accounts.forEach(function (p) {
        h += '<div class="rank"><div class="av" style="width:30px;height:30px;font-size:12px">' + initials(p.name) + '</div><div class="who"><div>' + esc(p.name) + roleTags(p) + '</div><small>ID ' + esc(p.shortId) + '</small></div>' + statusPill(p) + '</div>';
      });
      h += '</div>';
    });
    h += '<button class="btn" style="width:100%" onclick="closeAsk()">Close</button></div>';
    closeAsk();
    var bg = document.createElement('div'); bg.className = 'mbg'; bg.id = 'mbg'; bg.innerHTML = h;
    document.body.appendChild(bg);
  }).catch(function (e) { toast(e.message); });
}
function peopleTable(mode, emptyText) {
  var q = ($('q') ? $('q').value : '').trim().toLowerCase();
  var rows = LIST.filter(function (p) {
    return !q || String(p.shortId).indexOf(q) >= 0 || String(p.name).toLowerCase().indexOf(q) >= 0;
  });
  var head = mode === 'hosts'
    ? '<th>User</th><th>Agency</th><th>Type</th><th>Earned</th><th>Actions</th>'
    : mode === 'users'
      ? '<th>User</th><th>Status</th><th>ID ban</th><th>Live ban</th><th>Device ban</th><th>Devices</th><th>Coins</th><th>Earned</th><th>Created at</th><th>Actions</th>'
      : '<th>User</th><th>Coins</th><th>Earned</th><th>Actions</th>';
  var body = rows.map(function (p) { return mode === 'users' ? bigUserRow(p) : userRow(p, mode); }).join('');
  $('tbl').innerHTML = rows.length
    ? '<div class="wrap"><table class="tbl"><tr>' + head + '</tr>' + body + '</table></div><div class="sub" style="margin-top:10px">Showing ' + rows.length + ' of ' + LIST.length + ' entries</div>'
    : '<div class="empty">' + emptyText + '</div>';
}
function peoplePage(action, mode, emptyText, topHtml) {
  return api(action).then(function (d) {
    LIST = d.users || [];
    $('main').innerHTML = (topHtml || '') + '<div class="card"><div class="bar"><input id="q" placeholder="Search by ID or name"></div><div id="tbl"></div></div>';
    $('q').addEventListener('input', function () { peopleTable(mode, emptyText); });
    peopleTable(mode, emptyText);
  });
}
function pUsers() {
  return peoplePage('users', 'users', 'No users found').then(function () {
    var n = LIST.length, coins = 0, banned = 0, live = 0;
    LIST.forEach(function (p) { coins += p.coins; if (p.idBan || p.deviceBan) banned++; if (p.live) live++; });
    var top = '<div class="card"><div class="stats">' +
      '<div class="stat" style="background:#f1efff"><div class="ico" style="background:linear-gradient(135deg,#7b6cf6,#5b4fcf)">&#128101;</div><div><b>' + fmt(n) + '</b><span>Total users</span></div></div>' +
      '<div class="stat" style="background:#fff0f3"><div class="ico" style="background:linear-gradient(135deg,#ff7a9c,#e53950)">&#128308;</div><div><b>' + fmt(live) + '</b><span>Live now</span></div></div>' +
      '<div class="stat" style="background:#fde8e8"><div class="ico" style="background:linear-gradient(135deg,#f87171,#c0392b)">&#128683;</div><div><b>' + fmt(banned) + '</b><span>Banned users</span></div></div>' +
      '<div class="stat" style="background:#fffbe6"><div class="ico" style="background:linear-gradient(135deg,#facc15,#d4a00a)">&#129689;</div><div><b>' + fmt(coins) + '</b><span>Total coins</span></div></div>' +
      '</div></div>';
    $('main').insertAdjacentHTML('afterbegin', top);
  });
}
function pLive() { return peoplePage('live', 'live', 'No one is live right now'); }

// ---------- live control ----------
function pLiveControl() {
  return api('live_control').then(function (d) {
    var sw2 = function (kind, on, title, sub) {
      return '<div class="rank" style="padding:12px"><div class="ico" style="background:linear-gradient(135deg,' + (kind === 'audio' ? '#c084fc,#9333ea' : kind === 'notify' ? '#ffd166,#f59e0b' : '#ff7a9c,#e53950') + ')">' + (kind === 'audio' ? '&#127908;' : kind === 'notify' ? '&#128276;' : '&#127909;') + '</div>' +
        '<div class="who"><div style="font-weight:600">' + title + ' <span class="pill ' + (on ? 'st-on' : 'st-off') + '">' + (on ? 'ON' : 'OFF') + '</span></div><small>' + sub + '</small></div>' +
        '<label class="sw"><input type="checkbox"' + (on ? ' checked' : '') + ' onchange="liveSwitch(&quot;' + kind + '&quot;,this)"><span></span></label></div>';
    };
    var h = '<div class="card"><h2>Live switches</h2><div class="sub">Turn live on or off for everyone. Works right away, change it any time.</div>' +
      sw2('audio', d.audio, 'Audio Live', 'Every user can start audio live') +
      sw2('video', d.video, 'Video Live', 'Hosts and permitted IDs can start video live') +
      sw2('notify', d.notify, 'Live notification', 'When a host goes live, every phone gets a notification (once in 30 minutes per host)') + '</div>';
    h += '<div class="card"><h2>Guest video call</h2><div class="sub">On a video live, guests can always join with audio. To open the camera a guest needs at least this level. ' +
      'Levels: Lv 2 = 10,000 coins sent in gifts, Lv 3 = 50,000, Lv 4 = 200,000, Lv 5 = 500,000, Lv 6 = 1M, Lv 7 = 2M, Lv 8 = 5M, Lv 9 = 10M, Lv 10 = 20M.</div>' +
      '<div style="display:flex;gap:8px;align-items:center">From Lv <input id="vclv" inputmode="numeric" style="width:80px" value="' + d.videoCallLevel + '">' +
      '<button class="btn g sm" style="margin-left:auto" onclick="saveVcLevel()">Save</button></div></div>' +
      '<div class="card"><h2>Private messages</h2><div class="sub">To start a new chat a user needs at least this level. ' +
      'Replies are always allowed, and hosts, agencies, resellers and admins can always send. Lv 6 = 1M coins sent in gifts, Lv 7 = 2M, Lv 10 = 20M.</div>' +
      '<div style="display:flex;gap:8px;align-items:center">From Lv <input id="msglv" inputmode="numeric" style="width:80px" value="' + d.msgLevel + '">' +
      '<button class="btn g sm" style="margin-left:auto" onclick="saveMsgLevel()">Save</button></div></div>' +
      '<div class="card"><h2>Multi guest seats</h2><div class="sub">Most seats a video host can open (host + guests). More seats use more video data.</div>' +
      '<div class="bar" style="margin:0">' + [2, 4, 6, 9].map(function (n) {
        return '<button class="btn ' + (d.maxSeats === n ? '' : 'l') + ' sm" onclick="saveMaxSeats(' + n + ')">' + n + ' seats</button>';
      }).join('') + '</div></div>' +
      '<div class="card" id="pkcard"><div class="empty">Loading PK...</div></div>';
    h += '<div class="card"><h2>Video live permission</h2><div class="sub">This ID can go video live without being a host</div>' +
      '<div class="form"><input id="lp_id" data-id="1" inputmode="numeric" placeholder="Type user ID"></div>' +
      '<button class="btn g" style="width:100%;margin-top:10px" onclick="livePerm($(&quot;lp_id&quot;).value,true)">Give permission</button></div>';
    h += '<div class="card"><h2>Permitted IDs<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + d.users.length + '</span></h2><div style="height:10px"></div>';
    if (!d.users.length) h += '<div class="empty">No IDs yet</div>';
    d.users.forEach(function (p) {
      h += '<div class="rank"><div class="av" style="width:32px;height:32px;font-size:12px">' + initials(p.name) + '</div>' +
        '<div class="who"><div>' + esc(p.name) + roleTags(p) + '</div><small>ID ' + esc(p.shortId) + '</small></div>' +
        '<button class="btn r sm" onclick="livePerm(&quot;' + esc(p.shortId) + '&quot;,false)">Remove</button></div>';
    });
    $('main').innerHTML = h + '</div>';
    loadPk();
  });
}
function loadPk() {
  api('pk_config').then(function (d) {
    var c = d.config;
    var h = '<h2>PK battle</h2><div class="sub">Two video hosts battle; gifts during the PK add to each side. Hosts start it with the PK button.</div>' +
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><label><input type="checkbox" id="pk_on" style="width:auto"' + (c.on ? ' checked' : '') + '> PK on</label>' +
      '<span>Minutes <input id="pk_min" inputmode="numeric" style="width:70px" value="' + c.minutes + '"></span>' +
      '<button class="btn g sm" onclick="savePk()">Save</button></div>';
    if (d.history.length) {
      h += '<div class="wrap" style="margin-top:12px"><table class="tbl"><tr><th>Host A</th><th>Score</th><th>Host B</th><th>Winner</th><th>When</th></tr>';
      d.history.forEach(function (m) {
        var w = m.winner === 'a' ? m.nameA : m.winner === 'b' ? m.nameB : (m.winner === 'live' ? 'Live now' : 'Draw');
        h += '<tr><td>' + esc(m.nameA) + '</td><td>' + fmt(m.scoreA) + ' : ' + fmt(m.scoreB) + '</td><td>' + esc(m.nameB) + '</td><td>' + esc(w) + '</td><td>' + esc(when(m.ts)) + '</td></tr>';
      });
      h += '</table></div>';
    }
    if ($('pkcard')) $('pkcard').innerHTML = h;
  }).catch(function () {});
}
function savePk() {
  api('pk_save', { on: $('pk_on').checked, minutes: $('pk_min').value }).then(function () { toast('PK saved'); loadPk(); })
    .catch(function (e) { toast(e.message); });
}
function saveMaxSeats(n) {
  api('max_seats', { seats: n }).then(function (d) { toast('Up to ' + d.seats + ' seats'); go('livecontrol'); })
    .catch(function (e) { toast(e.message); });
}
function saveMsgLevel() {
  api('msg_level', { level: $('msglv').value }).then(function (d) { toast('Messages from Lv ' + d.level); })
    .catch(function (e) { toast(e.message); });
}
function saveVcLevel() {
  api('video_call_level', { level: $('vclv').value }).then(function (d) { toast('Video call from Lv ' + d.level); })
    .catch(function (e) { toast(e.message); });
}
function liveSwitch(kind, el) {
  var on = el.checked;
  api('live_config_save', { kind: kind, on: on }).then(function () {
    toast((kind === 'audio' ? 'Audio live' : kind === 'notify' ? 'Live notification' : 'Video live') + ' ' + (on ? 'ON' : 'OFF')); go('livecontrol');
  }).catch(function (e) { el.checked = !on; toast(e.message); });
}
function livePerm(shortId, on) {
  shortId = String(shortId || '').trim();
  if (!shortId) { toast('Enter a user ID'); return; }
  var run = function () {
    api('set_live_perm', { shortId: shortId, on: on }).then(function () {
      toast(on ? 'Permission given to ID ' + shortId : 'Permission removed'); go('livecontrol');
    }).catch(function (e) { toast(e.message); });
  };
  if (on) run(); else ask('Remove video live permission of ID ' + shortId + '?', '', run);
}
function pHosts() {
  var top = '<div class="card"><h2>Make a host directly</h2><div class="sub">Without an agency</div>' +
    '<div class="bar"><input id="hid" data-id="1" placeholder="User ID (e.g. 10002)" inputmode="numeric">' +
    '<button class="btn" onclick="setFlag(&quot;set_host&quot;,$(&quot;hid&quot;).value,true)">Make host</button></div></div>';
  return peoplePage('hosts', 'hosts', 'No hosts yet', top);
}
function pTraders() {
  var top = '<div class="card"><h2>Create reseller</h2><div class="sub">The reseller logs in to its own dashboard with this Gmail and password and sends coins to users</div><div class="form">' +
    '<label>User ID</label><input id="tid" data-id="1" inputmode="numeric" placeholder="Type user ID">' +
    '<label>Reseller name</label><input id="tname" placeholder="BD Coins">' +
    '<label>Gmail</label><input id="tem" type="email" placeholder="bdcoins@gmail.com">' +
    '<label>Phone (optional)</label><input id="tph" inputmode="tel" placeholder="01XXXXXXXXX">' +
    '<label>Password (at least 6 letters)</label><input id="tpw" placeholder="Password"></div>' +
    '<button class="btn" style="margin-top:12px;width:100%" onclick="makeReseller()">+ Create reseller</button></div>';
  return peoplePage('traders', 'traders', 'No coin traders yet', top);
}
function makeReseller() {
  var b = { shortId: $('tid').value.trim(), name: $('tname').value.trim(), email: $('tem').value.trim(), phone: $('tph').value.trim(), password: $('tpw').value };
  if (!b.shortId) { toast('Enter the user ID'); return; }
  if (!b.name) { toast('Enter the reseller name'); return; }
  if (!b.email) { toast('Enter the Gmail'); return; }
  if (b.password.length < 6) { toast('Password must be at least 6 characters'); return; }
  api('create_reseller_full', b).then(function () { toast('Reseller created'); go('traders'); }).catch(function (e) { toast(e.message); });
}

function setFlag(action, shortId, on) {
  shortId = String(shortId || '').trim();
  if (!shortId) { toast('Enter a user ID'); return; }
  var run = function () {
    api(action, { shortId: shortId, on: on }).then(function () { toast('Done'); go(PAGE_NAME); })
      .catch(function (e) { toast(e.message); });
  };
  if (on) run(); else ask('Are you sure?', '', run);
}
function coinsFor(shortId) {
  go('coins');
  setTimeout(function () { if ($('cid')) { $('cid').value = shortId; ecSearch(); } }, 50);
}

// ---------- agencies ----------
function pAgencies() {
  return api('agencies').then(function (d) {
    var h = '<div class="card"><h2>Create agency</h2><div class="sub">The agency logs in to its own dashboard with this Gmail and password</div><div class="form">' +
      '<label>User ID</label><input id="aid" data-id="1" placeholder="Type user ID" inputmode="numeric">' +
      '<label>Agency name</label><input id="aname" placeholder="BD Agency">' +
      '<label>Username</label><input id="auser" placeholder="bdagency">' +
      '<label>Gmail</label><input id="aem" type="email" placeholder="bdagency@gmail.com">' +
      '<label>Phone</label><input id="aph" inputmode="tel" placeholder="01XXXXXXXXX">' +
      '<label>Password (at least 6 letters)</label><input id="apw" placeholder="Password"></div>' +
      '<button class="btn" style="margin-top:12px;width:100%" onclick="makeAgency()">+ Create agency</button></div>';
    h += '<div class="card"><h2>All agencies<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + d.agencies.length + '</span></h2><div style="height:10px"></div>';
    if (!d.agencies.length) h += '<div class="empty">No agencies yet</div>';
    else {
      h += '<div class="wrap"><table class="tbl"><tr><th>Agency</th><th>Owner</th><th>Hosts</th><th>Requests</th><th>Income</th><th>Actions</th></tr>';
      d.agencies.forEach(function (a) {
        h += '<tr><td><div style="display:flex;align-items:center;gap:8px"><div class="av" style="width:30px;height:30px;font-size:12px;background:linear-gradient(135deg,#34d399,#0f9b6e)">' + initials(a.name) + '</div>' +
          '<div><div>' + esc(a.name) + '</div><small style="color:#8a8aa0">AG-' + esc(a.agencyCode) + '</small></div></div></td>' +
          '<td>' + esc(a.ownerName) + '<br><small style="color:#8a8aa0">ID ' + esc(a.ownerId) + '</small></td>' +
          '<td>' + a.hosts + '</td><td>' + a.requests + '</td><td>&#128142; ' + fmt(a.income) + '</td>' +
          '<td><div class="acts"><button class="btn l sm" onclick="agencyHosts(&quot;' + esc(a.agencyCode) + '&quot;)">Hosts</button>' +
          (ME.role === 'master' ? '<button class="btn r sm" onclick="removeAgency(&quot;' + esc(a.agencyCode) + '&quot;)">Remove</button>' : '') + '</div></td></tr>';
      });
      h += '</table></div>';
    }
    h += '</div><div id="ahosts"></div>';
    $('main').innerHTML = h;
  });
}
function makeAgency() {
  var id = $('aid').value.trim(), name = $('aname').value.trim();
  var b = { shortId: id, agencyName: name, username: $('auser').value.trim(), email: $('aem').value.trim(), phone: $('aph').value.trim(), password: $('apw').value };
  if (!id) { toast('Enter the user ID'); return; }
  if (!name) { toast('Enter the agency name'); return; }
  if (!b.email) { toast('Enter the Gmail'); return; }
  if (b.password.length < 6) { toast('Password must be at least 6 characters'); return; }
  api('create_agency_full', b).then(function (d) {
    toast(d.already ? 'This user already has agency ' + d.agencyCode : 'Agency created: ' + d.agencyCode);
    go('agencies');
  }).catch(function (e) { toast(e.message); });
}
function removeAgency(code) {
  ask('Remove agency ' + code + '? All its hosts will lose host status.', '', function () {
    api('remove_agency', { agencyCode: code }).then(function () { toast('Agency removed'); go('agencies'); })
      .catch(function (e) { toast(e.message); });
  });
}
function agencyHosts(code) {
  api('agency_hosts', { agencyCode: code }).then(function (d) {
    var h = '<div class="card"><h2>Hosts of AG-' + esc(code) + '</h2><div style="height:10px"></div>';
    if (!d.users.length) h += '<div class="empty">No hosts in this agency</div>';
    d.users.forEach(function (p) {
      h += '<div class="rank"><div class="av">' + initials(p.name) + '</div><div class="who"><div>' + esc(p.name) + roleTags(p) + '</div><small>ID ' + esc(p.shortId) + '</small></div>' +
        '<div class="amt" style="color:#d18a00">&#128142; ' + fmt(p.earned) + '</div></div>';
    });
    $('ahosts').innerHTML = h + '</div>';
    $('ahosts').scrollIntoView({ behavior: 'smooth' });
  }).catch(function (e) { toast(e.message); });
}

// ---------- finance ----------
var EC_ID = '', EC_COINS = 0;
function pCoins() {
  $('main').innerHTML =
    '<div class="card"><h2>Edit coins</h2><div class="sub">Only the owner can change coins. Type the ID, then write the exact number of coins.</div><div class="form">' +
    '<label>User ID</label><div class="bar" style="margin:0"><input id="cid" data-id="1" placeholder="Type user ID" inputmode="numeric">' +
    '<button class="btn" onclick="ecSearch()">Search</button></div></div>' +
    '<div id="cres" style="margin-top:12px"></div></div>';
  $('cid').addEventListener('keydown', function (e) { if (e.key === 'Enter') ecSearch(); });
  return Promise.resolve();
}
function ecSearch() {
  var id = $('cid').value.trim();
  if (!id) { toast('Enter a user ID'); return; }
  api('balance', { shortId: id }).then(function (d) {
    EC_ID = id; EC_COINS = d.user.coins;
    ecShow(d.user);
  }).catch(function (e) { $('cres').innerHTML = ''; toast(e.message); });
}
function ecShow(p) {
  $('cres').innerHTML =
    '<div class="rank"><div class="av">' + initials(p.name) + '</div><div class="who"><div>' + esc(p.name) + roleTags(p) + '</div><small>ID ' + esc(p.shortId) + '</small></div></div>' +
    '<div style="display:flex;align-items:center;gap:10px;margin-top:10px"><div><div class="sub" style="margin:0">Coins now</div>' +
    '<div style="font-size:26px;font-weight:700;color:#d18a00">&#129689; ' + fmt(EC_COINS) + '</div></div>' +
    '<button class="btn l" style="margin-left:auto" onclick="ecEdit()">&#9998; Edit</button></div><div id="cedit"></div>';
}
function ecEdit() {
  $('cedit').innerHTML =
    '<div style="border:2px solid #5b4fcf;border-radius:12px;padding:12px;margin-top:12px">' +
    '<label style="font-size:12px;color:#6b6b80">New number of coins</label>' +
    '<input id="cnew" inputmode="numeric" value="' + EC_COINS + '" style="width:100%;border:1px solid #5b4fcf;border-radius:10px;padding:10px 12px;font-size:20px;margin-top:4px">' +
    '<div id="cdiff" style="font-size:13px;margin-top:6px;min-height:18px"></div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:10px">' +
    '<button class="btn l" onclick="$(&quot;cedit&quot;).innerHTML=&quot;&quot;">Cancel</button>' +
    '<button class="btn r" onclick="ecSave(0)">Set to 0</button>' +
    '<button class="btn g" onclick="ecSave(null)">Save</button></div></div>';
  $('cnew').addEventListener('input', ecDiff);
  $('cnew').focus();
}
function ecDiff() {
  var v = $('cnew').value.replace(/[^0-9]/g, '');
  var box = $('cdiff');
  if (v === '') { box.textContent = ''; return; }
  var d = Number(v) - EC_COINS;
  box.style.color = d < 0 ? '#c0392b' : '#0d7a62';
  box.textContent = d === 0 ? 'No change' : 'Change: ' + (d > 0 ? '+' : '-') + fmt(Math.abs(d)) + ' coins';
}
function ecSave(fixed) {
  var v = fixed === 0 ? '0' : $('cnew').value.replace(/[^0-9]/g, '');
  if (v === '') { toast('Enter a number'); return; }
  var n = Number(v);
  ask('Set ID ' + EC_ID + ' coins from ' + fmt(EC_COINS) + ' to ' + fmt(n) + '?', '', function () {
    api('set_coins', { shortId: EC_ID, coins: n }).then(function (d) {
      toast('Saved. New balance: ' + fmt(d.coins));
      EC_COINS = d.coins;
      ecSearch();
    }).catch(function (e) { toast(e.message); });
  });
}
function coinAct() {}
function checkBalance() {}
var TX_NAMES = { transfer: 'Trader transfer', admin_add: 'Owner added', admin_remove: 'Owner removed',
  reward_daily: 'Daily check-in reward', reward_live: 'Video live reward', reward_live_audio: 'Audio live reward', salary: 'Salary',
  store_buy: 'Store purchase', store_gift: 'Store item given free' };

// ---------- gifts ----------
var GLIST = [], GEDIT = null;
function giftPic(g, size) {
  size = size || 44;
  if (g.icon && !isSvga(g.icon)) return '<img src="' + esc(g.icon) + '" style="width:' + size + 'px;height:' + size + 'px;border-radius:12px;object-fit:contain;flex-shrink:0;background:#f4f0ff">';
  if (g.icon || g.anim) return '<div class="ico" style="width:' + size + 'px;height:' + size + 'px;background:#7b2ff7;color:#fff;box-shadow:none;font-size:11px;font-weight:700">SVGA</div>';
  return '<div class="ico" style="width:' + size + 'px;height:' + size + 'px;background:#fde8f0;box-shadow:none;font-size:22px">' + (esc(g.emoji) || '&#127873;') + '</div>';
}
function pGifts() {
  return api('gift_list').then(function (d) {
    GLIST = d.gifts || [];
    drawGifts();
  });
}
function drawGifts() {
  var e = GEDIT || { name: '', emoji: '', price: '', icon: '', anim: '', on: true, order: GLIST.length };
  var h = '<div class="card"><h2>' + (e.id ? 'Edit gift' : 'Add gift') + '</h2><div class="sub">Users send these in video live and audio rooms. Price changes work right away, no app update needed.</div><div class="form">' +
    '<div style="display:grid;grid-template-columns:2fr 1fr;gap:8px"><div><label>Name</label><input id="gf_name" value="' + esc(e.name) + '" placeholder="Castle"></div>' +
    '<div><label>Emoji (optional)</label><input id="gf_emoji" value="' + esc(e.emoji) + '" placeholder="&#127984;"></div></div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><div><label>Price (coins)</label><input id="gf_price" inputmode="numeric" value="' + esc(e.price) + '" placeholder="1000000"></div>' +
    '<div><label>Order in list</label><input id="gf_order" inputmode="numeric" value="' + esc(e.order) + '" placeholder="0"></div></div>' +
    '<label>Icon in the gift list (.png, .webp or .svga)</label>' +
    '<div style="display:flex;gap:8px;align-items:center"><input id="gf_icon" style="flex:1" value="' + esc(e.icon) + '" placeholder="https://... or upload a file" onchange="giftPrev()">' +
    '<button class="btn sm" onclick="$(&quot;gf_ifile&quot;).click()">Upload</button>' +
    '<input type="file" id="gf_ifile" accept="*/*" style="display:none" onchange="giftUpload(this,&quot;gf_icon&quot;)"></div>' +
    '<label>Full screen animation when sent (.svga, optional)</label>' +
    '<div style="display:flex;gap:8px;align-items:center"><input id="gf_anim" style="flex:1" value="' + esc(e.anim) + '" placeholder="https://... or upload a file" onchange="giftPrev()">' +
    '<button class="btn sm" onclick="$(&quot;gf_afile&quot;).click()">Upload</button>' +
    '<input type="file" id="gf_afile" accept="*/*" style="display:none" onchange="giftUpload(this,&quot;gf_anim&quot;)"></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">' +
    '<div><div style="font-size:12px;color:#8a8aa0;margin-bottom:4px">Icon</div><div id="gf_pi" style="width:110px;height:110px;border-radius:14px;background:#1a1030;overflow:hidden"></div></div>' +
    '<div><div style="font-size:12px;color:#8a8aa0;margin-bottom:4px">Animation</div><div id="gf_pa" style="width:180px;height:180px;border-radius:14px;background:#1a1030;overflow:hidden"></div></div></div></div>' +
    '<div style="display:flex;align-items:center;gap:10px;margin-top:12px"><span style="font-size:13px">Show in app</span>' +
    '<label class="sw"><input type="checkbox" id="gf_on"' + (e.on !== false ? ' checked' : '') + '><span></span></label>' +
    (e.id ? '<button class="btn l sm" style="margin-left:auto" onclick="giftCancel()">Cancel</button>' : '') +
    '<button class="btn"' + (e.id ? '' : ' style="margin-left:auto"') + ' onclick="giftSave()">' + (e.id ? 'Save changes' : '+ Add gift') + '</button></div></div>';

  h += '<div class="card"><h2>Gifts<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + GLIST.length + '</span></h2><div style="height:10px"></div>';
  if (!GLIST.length) h += '<div class="empty">No gifts yet</div>';
  GLIST.forEach(function (g, i) {
    h += '<div class="rank" style="' + (g.on === false ? 'opacity:.55' : '') + '">' + giftPic(g) +
      '<div class="who"><div>' + esc((g.emoji ? g.emoji + ' ' : '') + g.name) + '</div><small>' + (g.anim ? 'Full screen animation' : 'No animation') + (g.on === false ? ' &middot; Hidden' : '') + '</small></div>' +
      '<div style="text-align:right"><div class="amt" style="color:#d18a00">&#129689; ' + fmt(g.price) + '</div>' +
      '<div class="acts" style="margin-top:4px"><button class="btn l sm" onclick="giftEdit(' + i + ')">Edit</button><button class="btn r sm" onclick="giftDel(' + i + ')">Delete</button></div></div></div>';
  });
  h += '</div>';
  $('main').innerHTML = h;
  giftPrev();
}
function giftShow(boxId, u) {
  var box = $(boxId);
  if (!box) return;
  box.innerHTML = '';
  if (u.indexOf('https://') !== 0) return;
  if (!isSvga(u)) { box.innerHTML = '<img src="' + esc(u) + '" style="width:100%;height:100%;object-fit:contain">'; return; }
  var inner = boxId + '_s';
  box.innerHTML = '<div id="' + inner + '" style="width:100%;height:100%"></div>';
  loadSvgaLib(function () {
    try {
      var player = new SVGA.Player('#' + inner), parser = new SVGA.Parser('#' + inner);
      parser.load(u, function (item) { player.setVideoItem(item); player.startAnimation(); },
        function () { box.innerHTML = '<div class="empty" style="color:#fff;font-size:12px">Could not play</div>'; });
    } catch (err) { box.innerHTML = '<div class="empty" style="color:#fff;font-size:12px">Could not play</div>'; }
  });
}
function giftPrev() {
  giftShow('gf_pi', (($('gf_icon') || {}).value || '').trim());
  giftShow('gf_pa', (($('gf_anim') || {}).value || '').trim());
}
function giftUpload(inp, field) {
  var f = inp.files && inp.files[0];
  inp.value = '';
  if (!f) { toast('No file picked'); return; }
  var nm = String(f.name || '').toLowerCase();
  var okExt = field === 'gf_anim' ? /[.]svga$/.test(nm) : /[.](svga|png|webp|jpg|jpeg|gif)$/.test(nm);
  if (!okExt) { toast(field === 'gf_anim' ? 'Pick a .svga file (this is ' + (nm || 'unknown') + ')' : 'Pick a .png, .webp or .svga file'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var r = new FileReader();
  toast('Uploading ' + f.name + '...');
  r.onerror = function () { toast('Could not read the file'); };
  r.onload = function () {
    api('upload_asset', { name: nm, data: String(r.result) }).then(function (d) {
      GEDIT = giftRead();
      GEDIT[field === 'gf_anim' ? 'anim' : 'icon'] = d.url;
      $(field).value = d.url;
      toast('File uploaded');
      giftPrev();
    }).catch(function (err) { toast(err.message); });
  };
  r.readAsDataURL(f);
}
function giftRead() {
  var e = GEDIT || {};
  return { id: e.id, name: $('gf_name').value, emoji: $('gf_emoji').value, price: $('gf_price').value,
    order: $('gf_order').value, icon: $('gf_icon').value.trim(), anim: $('gf_anim').value.trim(), on: $('gf_on').checked };
}
function giftEdit(i) { GEDIT = Object.assign({}, GLIST[i]); drawGifts(); window.scrollTo(0, 0); }
function giftCancel() { GEDIT = null; drawGifts(); }
function giftSave() {
  var e = giftRead();
  if (!e.name.trim()) { toast('Enter a gift name'); return; }
  if (!(parseInt(e.price, 10) >= 1)) { toast('Enter a price'); return; }
  api('gift_save', { gift: e }).then(function () { toast(e.id ? 'Gift saved' : 'Gift added'); GEDIT = null; go('gifts'); })
    .catch(function (err) { toast(err.message); });
}
function giftDel(i) {
  var g = GLIST[i];
  ask('Delete the gift ' + g.name + '?', '', function () {
    api('gift_delete', { id: g.id }).then(function () { toast('Gift deleted'); go('gifts'); })
      .catch(function (e) { toast(e.message); });
  });
}

// ---------- store ----------
var SITEMS = [], SEDIT = null;
var STYPES = { frame: ['Frame', '#fff1dc', '#9a5b00', '&#128081;'], entry: ['Entry', '#fde8f0', '#a3245a', '&#128663;'], vip: ['VIP', '#eeedfe', '#4a3fb0', '&#128142;'] };
function itemPic(it, size) {
  var t = STYPES[it.type] || STYPES.frame;
  size = size || 44;
  if (it.image && isSvga(it.image)) return '<div class="ico" style="width:' + size + 'px;height:' + size + 'px;background:#7b2ff7;color:#fff;box-shadow:none;font-size:11px;font-weight:700">SVGA</div>';
  if (it.image) return '<img src="' + esc(it.image) + '" style="width:' + size + 'px;height:' + size + 'px;border-radius:12px;object-fit:cover;flex-shrink:0;background:' + t[1] + '">';
  return '<div class="ico" style="width:' + size + 'px;height:' + size + 'px;background:' + t[1] + ';color:' + t[2] + ';box-shadow:none">' + t[3] + '</div>';
}
function isSvga(u) { return /\\.svga(\\?|$|&)/i.test(String(u || '')); }
function typeTag(type) {
  var t = STYPES[type] || STYPES.frame;
  return '<span class="tag" style="background:' + t[1] + ';color:' + t[2] + ';margin-left:0">' + t[0] + '</span>';
}
function pStore() {
  return api('store_items').then(function (d) {
    SITEMS = d.items || [];
    drawStore();
  });
}
function drawStore() {
  var e = SEDIT || { type: 'frame', name: '', price: '', days: 30, image: '', active: true };
  var h = '<div class="card"><h2>' + (e.id ? 'Edit item' : 'Add item') + '</h2><div class="sub">Frames, entry effects and VIP that users buy with coins</div><div class="form">' +
    '<label>Type</label><div class="bar" style="margin:0">' +
    ['frame', 'entry', 'vip'].map(function (t) {
      return '<button class="btn ' + (e.type === t ? '' : 'l') + ' sm" onclick="setEdit(&quot;type&quot;,&quot;' + t + '&quot;)">' + STYPES[t][0] + '</button>';
    }).join('') + '</div>' +
    '<label>Name</label><input id="s_name" value="' + esc(e.name) + '" placeholder="Golden Crown">' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><div><label>Price (coins)</label><input id="s_price" inputmode="numeric" value="' + esc(e.price) + '" placeholder="Type price"></div>' +
    '<div><label>Days</label><input id="s_days" inputmode="numeric" value="' + esc(e.days) + '" placeholder="Type days"></div></div>' +
    '<label>Picture or animation (.png, .webp or .svga)</label>' +
    '<div style="display:flex;gap:8px;align-items:center"><input id="s_img" style="flex:1" value="' + esc(e.image) + '" placeholder="https://... or upload a file" onchange="showPrev()">' +
    '<button class="btn sm" onclick="$(&quot;s_file&quot;).click()">Upload file</button>' +
    '<input type="file" id="s_file" accept=".svga,.png,.webp,.jpg,.jpeg,.gif" style="display:none" onchange="uploadAsset(this)"></div>' +
    '<div id="s_prev" style="margin-top:10px;width:220px;height:220px;border-radius:14px;background:#1a1030;display:none;overflow:hidden"></div></div>' +
    '<div style="display:flex;align-items:center;gap:10px;margin-top:12px"><span style="font-size:13px">Show in shop</span>' +
    '<label class="sw"><input type="checkbox" id="s_act"' + (e.active !== false ? ' checked' : '') + '><span></span></label>' +
    (e.id ? '<button class="btn l sm" style="margin-left:auto" onclick="cancelEdit()">Cancel</button>' : '') +
    '<button class="btn"' + (e.id ? '' : ' style="margin-left:auto"') + ' onclick="saveItem()">' + (e.id ? 'Save changes' : '+ Add item') + '</button></div></div>';

  h += '<div class="card"><h2>Store items<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + SITEMS.length + '</span></h2><div style="height:10px"></div>';
  if (!SITEMS.length) h += '<div class="empty">No items yet</div>';
  SITEMS.forEach(function (it, i) {
    h += '<div class="rank" style="' + (it.active === false ? 'opacity:.55' : '') + '">' + itemPic(it) +
      '<div class="who"><div>' + esc(it.name) + '</div><small>' + typeTag(it.type) + ' ' + it.days + ' days' + (it.active === false ? ' &middot; Hidden' : '') + '</small></div>' +
      '<div style="text-align:right"><div class="amt" style="color:#d18a00">&#129689; ' + fmt(it.price) + '</div>' +
      '<div class="acts" style="margin-top:4px"><button class="btn l sm" onclick="editItem(' + i + ')">Edit</button><button class="btn r sm" onclick="delItem(' + i + ')">Delete</button></div></div></div>';
  });
  h += '</div>';

  var opts = SITEMS.map(function (it) { return '<option value="' + esc(it.id) + '">' + esc(STYPES[it.type] ? STYPES[it.type][0] : '') + ' - ' + esc(it.name) + '</option>'; }).join('');
  h += '<div class="card"><h2>Give for free</h2><div class="sub">No coins are taken from the user</div><div class="form">' +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px"><div><label>User ID</label><input id="g_id" data-id="1" inputmode="numeric" placeholder="Type user ID"></div>' +
    '<div><label>Days</label><input id="g_days" inputmode="numeric" value="30"></div></div>' +
    '<label>Item</label><select id="g_item" style="width:100%;border:1px solid #dcdce8;border-radius:10px;padding:10px 12px;font:inherit;background:#fff">' + opts + '</select></div>' +
    '<div class="row2"><button class="btn g" onclick="giveItem()">Give item</button><button class="btn l" onclick="userItems()">See user items</button></div>' +
    '<div id="g_res" style="margin-top:12px"></div></div>';
  $('main').innerHTML = h;
  showPrev();
}
// preview: SVGA plays with the web SVGA player, pictures show as they are
var SVGA_LIB = null;
function loadSvgaLib(cb) {
  if (window.SVGA) return cb();
  if (SVGA_LIB) { SVGA_LIB.push(cb); return; }
  SVGA_LIB = [cb];
  var sc = document.createElement('script');
  sc.src = 'https://cdn.jsdelivr.net/npm/svgaplayerweb@2.3.1/build/svga.min.js';
  sc.onload = function () { SVGA_LIB.forEach(function (f) { f(); }); };
  sc.onerror = function () { toast('Could not load the SVGA preview'); };
  document.head.appendChild(sc);
}
function showPrev() {
  var box = $('s_prev'), u = ($('s_img') || {}).value || '';
  if (!box) return;
  box.innerHTML = '';
  if (!/^https:\\/\\//.test(u)) { box.style.display = 'none'; return; }
  box.style.display = 'block';
  if (!isSvga(u)) {
    box.innerHTML = '<img src="' + esc(u) + '" style="width:100%;height:100%;object-fit:contain">';
    return;
  }
  box.innerHTML = '<div id="s_svga" style="width:100%;height:100%"></div>';
  loadSvgaLib(function () {
    try {
      var player = new SVGA.Player('#s_svga'), parser = new SVGA.Parser('#s_svga');
      parser.load(u, function (item) { player.setVideoItem(item); player.startAnimation(); },
        function () { box.innerHTML = '<div class="empty" style="color:#fff">Could not play this file</div>'; });
    } catch (err) { box.innerHTML = '<div class="empty" style="color:#fff">Could not play this file</div>'; }
  });
}
function uploadAsset(inp) {
  var f = inp.files && inp.files[0];
  if (!f) return;
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name, data: String(r.result) }).then(function (d) {
      $('s_img').value = d.url;
      if (SEDIT) SEDIT.image = d.url;
      toast('File uploaded');
      showPrev();
    }).catch(function (err) { toast(err.message); });
  };
  r.readAsDataURL(f);
}
function setEdit(k, v) { SEDIT = readEdit(); SEDIT[k] = v; drawStore(); }
function readEdit() {
  var e = SEDIT || { type: 'frame' };
  return { id: e.id, type: e.type, name: $('s_name').value, price: $('s_price').value, days: $('s_days').value, image: $('s_img').value, active: $('s_act').checked };
}
function editItem(i) { SEDIT = Object.assign({}, SITEMS[i]); drawStore(); window.scrollTo(0, 0); }
function cancelEdit() { SEDIT = null; drawStore(); }
function saveItem() {
  var e = readEdit();
  if (!e.name.trim()) { toast('Enter a name'); return; }
  if (e.price === '') { toast('Enter a price'); return; }
  api('store_save', { item: e }).then(function () { toast(e.id ? 'Item saved' : 'Item added'); SEDIT = null; go('store'); })
    .catch(function (err) { toast(err.message); });
}
function delItem(i) {
  var it = SITEMS[i];
  ask('Delete ' + it.name + ' from the store?', '', function () {
    api('store_delete', { id: it.id }).then(function () { toast('Item deleted'); go('store'); })
      .catch(function (e) { toast(e.message); });
  });
}
function giveItem() {
  var id = $('g_id').value.trim(), days = $('g_days').value.trim(), item = $('g_item').value;
  if (!id) { toast('Enter a user ID'); return; }
  if (!item) { toast('Add an item first'); return; }
  api('store_give', { shortId: id, itemId: item, days: days }).then(function () { toast('Item given to ID ' + id); userItems(); })
    .catch(function (e) { toast(e.message); });
}
function userItems() {
  var id = $('g_id').value.trim();
  if (!id) { toast('Enter a user ID'); return; }
  api('user_items', { shortId: id }).then(function (d) {
    var h = '<div style="font-size:13px;margin-bottom:6px">Items of ID ' + esc(id) + '</div>';
    if (!d.items.length) h += '<div class="empty" style="padding:10px 0">No items</div>';
    d.items.forEach(function (it) {
      var left = Math.ceil((it.expires - Date.now()) / 86400000);
      h += '<div class="rank">' + itemPic(it, 36) + '<div class="who"><div>' + esc(it.name) + (it.equipped ? ' <span class="tag">In use</span>' : '') + '</div><small>' + typeTag(it.type) + ' ' + left + ' days left</small></div>' +
        '<button class="btn r sm" onclick="takeItem(&quot;' + esc(id) + '&quot;,&quot;' + esc(it.id) + '&quot;)">Remove</button></div>';
    });
    $('g_res').innerHTML = h;
  }).catch(function (e) { toast(e.message); });
}
function takeItem(shortId, itemId) {
  ask('Remove this item from ID ' + shortId + '?', '', function () {
    api('store_take', { shortId: shortId, itemId: itemId }).then(function () { toast('Item removed'); userItems(); })
      .catch(function (e) { toast(e.message); });
  });
}

// ---------- salary ----------
var PLANS = [], DAY_MIN = 60;
function pPlans() {
  return api('salary_plans').then(function (d) {
    PLANS = d.plans || [];
    DAY_MIN = d.dayMinutes || 60;
    drawPlans();
  });
}
function drawPlans() {
  if (ME.role !== 'master') {
    var v = '<div class="card"><h2>Salary plan</h2><div class="sub">View only. Only the owner can change plans.</div>';
    if (!PLANS.length) v += '<div class="empty">No plans yet</div>';
    PLANS.forEach(function (p, i) {
      v += '<div class="rank"><div class="who"><div>Plan ' + (i + 1) + '</div><small>Gift target &#128142; ' + fmt(p.target) + '</small></div><div class="amt" style="color:#d18a00">&#129689; ' + fmt(p.salary) + '</div></div>';
    });
    $('main').innerHTML = v + '</div>';
    return;
  }
  var h = '<div class="card"><h2>Live day rule</h2><div class="sub">A day counts (tick in Live Record, salary days) only when the host is live at least this many minutes that day, video and audio together.</div>' +
    '<div style="display:flex;gap:8px;align-items:center"><input id="daymin" inputmode="numeric" style="width:110px" value="' + DAY_MIN + '"> minutes per day' +
    '<button class="btn g sm" style="margin-left:auto" onclick="saveDayMin()">Save</button></div></div>';
  h += '<div class="card"><h2>Salary plan<button class="btn sm" style="margin-left:auto" onclick="addPlan()">+ Add plan</button></h2>' +
    '<div class="sub">Host reaches the gift target in a month and gets this salary in coins.</div>';
  if (!PLANS.length) h += '<div class="empty">No plans yet. Tap + Add plan.</div>';
  PLANS.forEach(function (p, i) {
    h += '<div style="border:1px solid #ececf3;border-radius:12px;padding:10px;margin-bottom:8px">' +
      '<div style="display:flex;align-items:center;margin-bottom:6px"><b style="font-size:13px">Plan ' + (i + 1) + '</b>' +
      '<button class="btn r sm" style="margin-left:auto" onclick="delPlan(' + i + ')">Delete</button></div>' +
      '<div class="form" style="display:grid;grid-template-columns:1fr 1fr;gap:6px">' +
      '<div><label style="margin-top:0">Gift target (coins)</label><input inputmode="numeric" value="' + (p.target || '') + '" oninput="PLANS[' + i + '].target=this.value" placeholder="Type coins"></div>' +
      '<div><label style="margin-top:0">Salary (coins)</label><input inputmode="numeric" value="' + (p.salary || '') + '" oninput="PLANS[' + i + '].salary=this.value" placeholder="Type coins"></div>' +
      '</div></div>';
  });
  h += '<button class="btn g" style="width:100%;margin-top:6px" onclick="savePlans()">Save plans</button></div>';
  $('main').innerHTML = h;
}
function addPlan() { PLANS.push({ target: '', salary: '' }); drawPlans(); }
function delPlan(i) { PLANS.splice(i, 1); drawPlans(); }
function savePlans() {
  var bad = PLANS.some(function (p) { return !(parseInt(p.target, 10) > 0) || !(parseInt(p.salary, 10) > 0); });
  if (bad) { toast('Every plan needs a target and a salary'); return; }
  api('salary_save', { plans: PLANS }).then(function (d) { PLANS = d.plans; drawPlans(); toast('Plans saved'); })
    .catch(function (e) { toast(e.message); });
}
var SAL_MONTH = '';
function saveDayMin() {
  api('day_minutes_save', { minutes: $('daymin').value }).then(function (d) { DAY_MIN = d.dayMinutes; toast('Saved: ' + DAY_MIN + ' minutes per day'); })
    .catch(function (e) { toast(e.message); });
}
function pSalary() {
  return api('salary_summary', { month: SAL_MONTH }).then(function (d) {
    SAL_MONTH = d.month;
    var opts = d.months.map(function (m) { return '<option' + (m === d.month ? ' selected' : '') + '>' + esc(m) + '</option>'; }).join('');
    var tt = 0, paid = 0;
    d.rows.forEach(function (r) { tt += r.salary; if (r.paid) paid++; });
    var h = '<div class="card"><div class="stats">' +
      '<div class="stat" style="background:#f1efff"><div class="ico" style="background:linear-gradient(135deg,#7b6cf6,#5b4fcf)">&#127908;</div><div><b>' + d.rows.length + '</b><span>Hosts</span></div></div>' +
      '<div class="stat" style="background:#fffbe6"><div class="ico" style="background:linear-gradient(135deg,#facc15,#d4a00a)">&#129689;</div><div><b>' + fmt(tt) + '</b><span>Total salary (coins)</span></div></div>' +
      '<div class="stat" style="background:#fff5e8"><div class="ico" style="background:linear-gradient(135deg,#ffb547,#f07b16)">&#10003;</div><div><b>' + paid + '</b><span>Paid</span></div></div>' +
      '</div></div>';
    h += '<div class="card"><h2>Salary summary<select id="smonth" style="margin-left:auto;border:1px solid #dcdce8;border-radius:8px;padding:5px 8px;font:inherit" onchange="SAL_MONTH=this.value;go(&quot;salary&quot;)">' + opts + '</select></h2>' +
      '<div class="sub">Gift coins received this month and the salary by plan</div>';
    if (!d.plans.length) h += '<div class="sub" style="color:#c0392b">No salary plan yet. Add one in Finance &rarr; Salary Plan.</div>';
    if (!d.rows.length) h += '<div class="empty">No hosts for this month</div>';
    else {
      h += '<div class="wrap"><table class="tbl"><tr><th>#</th><th>Host ID</th><th>Name</th><th>Agency</th><th>Gifts</th><th>Salary (coins)</th><th>Status</th></tr>';
      d.rows.forEach(function (r, i) {
        var has = r.salary > 0;
        h += '<tr><td>' + (i + 1) + '</td><td>' + esc(r.shortId) + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.agency || '-') + '</td>' +
          '<td>&#128142; ' + fmt(r.gifts) + '</td><td>&#129689; ' + fmt(r.salary) + '</td><td>' +
          (!has ? '<span style="color:#9a9ab0">No target</span>' : r.paid ? '<span class="pill st-on">&#10003; Paid</span>' :
            (ME.role === 'master' ? '<button class="btn g sm" onclick="paySalary(&quot;' + esc(r.shortId) + '&quot;,' + r.salary + ')">Pay</button>' : '<span style="color:#9a9ab0">Unpaid</span>')) +
          '</td></tr>';
      });
      h += '<tr style="font-weight:600"><td></td><td colspan="4">Total</td><td>&#129689; ' + fmt(tt) + '</td><td></td></tr></table></div>';
    }
    $('main').innerHTML = h + '</div>';
  });
}
function paySalary(shortId, amount) {
  ask('Pay ' + fmt(amount) + ' coins salary to ID ' + shortId + '?', '', function () {
    api('salary_pay', { shortId: shortId, month: SAL_MONTH, amount: amount }).then(function () { toast('Salary paid'); go('salary'); })
      .catch(function (e) { toast(e.message); });
  });
}



// ---------- reports ----------
var REASON_NAMES = { nudity: 'Nudity or sexual content', abuse: 'Abuse or bullying', spam: 'Spam or scam', fake: 'Fake account', minor: 'Under 18', other: 'Other' };
function pReports() {
  return api('reports').then(function (d) {
    var q = '&quot;';
    var h = '<div class="card"><h2>Reports</h2><div class="sub">Users reported from the app. Ban the ID, or Dismiss when it is fine.</div>';
    if (!d.reports.length) h += '<div class="empty">No new reports</div>';
    else {
      h += '<div class="wrap"><table class="tbl"><tr><th>Reported user</th><th>Reason</th><th>Where</th><th>Reported by</th><th>Date</th><th>Actions</th></tr>';
      d.reports.forEach(function (r) {
        h += '<tr><td><b>' + esc(r.toName) + '</b><br><small style="color:#8a8aa0">ID ' + esc(r.toId) + (r.times > 1 ? ' &middot; ' + r.times + ' reports' : '') + '</small>' +
          (r.toBanned ? ' <span class="pill st-off">Banned</span>' : '') + '</td>' +
          '<td>' + esc(REASON_NAMES[r.reason] || r.reason) + '</td><td>' + esc(r.where) + '</td>' +
          '<td>' + esc(r.fromName) + '<br><small style="color:#8a8aa0">ID ' + esc(r.fromId) + '</small></td>' +
          '<td>' + esc(when(r.ts)) + '</td>' +
          '<td><div class="acts">' + (r.toBanned ? '' : '<button class="btn r sm" onclick="reportBan(' + q + esc(r.toId) + q + ',' + q + r.id + q + ')">Ban ID</button>') +
          '<button class="btn l sm" onclick="reportDone(' + q + r.id + q + ')">Dismiss</button></div></td></tr>';
      });
      h += '</table></div>';
    }
    $('main').innerHTML = h + '</div>';
  });
}
function reportBan(shortId, id) {
  api('set_ban', { shortId: shortId, kind: 'id', on: true }).then(function () {
    return api('report_done', { id: id });
  }).then(function () { toast('Banned'); go('reports'); }).catch(function (e) { toast(e.message); });
}
function reportDone(id) {
  api('report_done', { id: id }).then(function () { toast('Dismissed'); go('reports'); }).catch(function (e) { toast(e.message); });
}

// ---------- banners ----------
var BANNERS = [];

// ---------- game control (free chips only) ----------
var GC = null, GUP = null;
function gIcon(v, size) {
  size = size || 40;
  if (v && v.indexOf('https://') === 0) {
    if (/\\.svga(\\?|$)/i.test(v) || v.indexOf('svga') > 0) return '<span class="pill" style="display:inline-block;width:' + size + 'px;text-align:center">SVGA</span>';
    return '<img src="' + esc(v) + '" style="width:' + size + 'px;height:' + size + 'px;object-fit:contain;border-radius:8px">';
  }
  return '<span style="font-size:' + Math.round(size * 0.8) + 'px">' + esc(v || '') + '</span>';
}
function gSel(id, val, opts) {
  var h = '<select id="' + id + '">';
  opts.forEach(function (o) { h += '<option value="' + o[0] + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; });
  return h + '</select>';
}
var LEVELS = [['low', 'Low (players win less)'], ['mid', 'Mid'], ['high', 'High (players win more)']];
var FREQS = [['high', 'Often'], ['mid', 'Sometimes'], ['low', 'Rarely']];
function pGames() {
  return api('game_config').then(function (d) {
    GC = d;
    var g = d.greedy, t = d.teenpatti, st = d.stats || {};
    function stat(name, k) { var x = st[k] || {}; return '<tr><td>' + name + '</td><td>' + fmt(x.plays || 0) + '</td><td>' + fmt(x.bets || 0) + '</td><td>' + fmt(x.wins || 0) + '</td></tr>'; }
    var h = '<div class="card"><h2>Game Control</h2><div class="sub">Games use chips only. Chips are given free (daily, or by you below); they cannot be bought and never turn into coins or income.</div>' +
      '<div style="display:flex;gap:8px;align-items:center">Free chips every day <input id="gdaily" inputmode="numeric" style="width:120px" value="' + d.daily + '">' +
      '<button class="btn g sm" onclick="gSaveDaily()">Save</button></div></div>' +
      '<div class="card"><h2>Give chips</h2><div class="sub">Give game chips to any user ID, free.</div>' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">User ID <input id="gc_id" inputmode="numeric" style="width:110px">' +
      ' Chips <input id="gc_amt" inputmode="numeric" style="width:130px" placeholder="100000">' +
      ' <button class="btn g sm" onclick="gGive()">Give</button></div></div>' +
      '<div class="card"><h2>Game list</h2><div class="sub">Games shown in the app. Greedy and Teen Patti turn on or off with their own Game on switch below. ' +
      'Add other games by link (https://). They open inside the app.</div><div id="glist"></div>' +
      '<div class="acts" style="margin-top:10px"><button class="btn l sm" onclick="glAdd()">Add game</button>' +
      '<button class="btn g sm" onclick="glSave()">Save list</button></div></div>';
    // ---- greedy ----
    h += '<div class="card"><h2>Greedy</h2>' +
      '<div class="acts" style="flex-wrap:wrap;gap:12px;align-items:center">' +
      '<label><input type="checkbox" id="g_on" style="width:auto"' + (g.on ? ' checked' : '') + '> Game on</label>' +
      '<span>Round seconds <input id="g_sec" inputmode="numeric" style="width:70px" value="' + g.roundSec + '"></span>' +
      '<span>Win level ' + gSel('g_level', g.level, LEVELS) + '</span></div>' +
      '<div style="margin:12px 0;display:flex;gap:10px;align-items:center">Center picture ' + (g.center ? gIcon(g.center, 48) : '<span class="pill">Lion (normal)</span>') +
      ' <button class="btn l sm" onclick="gUpload(\\'greedy\\',\\'center\\',-1)">Upload</button>' +
      (g.center ? ' <button class="btn l sm" onclick="gClear(\\'greedy\\',\\'center\\',-1)">Reset</button>' : '') + '</div>' +
      '<div class="wrap"><table class="tbl"><tr><th>#</th><th>Icon</th><th>Name</th><th>Times (x)</th><th>Can win</th><th>How often</th><th></th></tr>';
    g.items.forEach(function (it, i) {
      h += '<tr><td>' + (i + 1) + '</td><td style="text-align:center;cursor:pointer" onclick="gUpload(\\'greedy\\',\\'item\\',' + i + ')">' + gIcon(it.icon) +
        '<br><span class="pill" style="font-size:11px">Change</span></td>' +
        '<td><input id="gi_name' + i + '" style="width:100px" value="' + esc(it.name) + '"></td>' +
        '<td><input id="gi_mult' + i + '" inputmode="decimal" style="width:70px" value="' + it.mult + '"></td>' +
        '<td><input type="checkbox" id="gi_on' + i + '" style="width:auto"' + (it.on ? ' checked' : '') + '></td>' +
        '<td>' + gSel('gi_freq' + i, it.freq, FREQS) + '</td>' +
        '<td><button class="btn l sm" onclick="gUpload(\\'greedy\\',\\'item\\',' + i + ')">Icon</button></td></tr>';
    });
    h += '</table></div><button class="btn g" style="margin-top:12px" onclick="gSave(\\'greedy\\')">Save Greedy</button>' +
      '<div style="margin-top:16px;padding-top:12px;border-top:1px solid #eee;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>Next result</b> ' +
      gSel('g_next', g.next, [[-1, 'Auto']].concat(g.items.map(function (it, i) { return [i, it.name + ' x' + it.mult]; }))) +
      ' <button class="btn r sm" onclick="gNext(\\'greedy\\')">Set</button><span class="sub" style="margin:0">One round only, then back to Auto</span></div></div>';
    // ---- teen patti ----
    h += '<div class="card"><h2>Teen Patti</h2>' +
      '<div class="acts" style="flex-wrap:wrap;gap:12px;align-items:center">' +
      '<label><input type="checkbox" id="t_on" style="width:auto"' + (t.on ? ' checked' : '') + '> Game on</label>' +
      '<span>Round seconds <input id="t_sec" inputmode="numeric" style="width:70px" value="' + t.roundSec + '"></span>' +
      '<span>Win level ' + gSel('t_level', t.level, LEVELS) + '</span>' +
      '<span>Pays (x) <input id="t_mult" inputmode="decimal" style="width:70px" value="' + t.mult + '"></span></div>' +
      '<div style="margin:12px 0;display:flex;gap:10px;align-items:center">Card back ' + (t.cardBack ? gIcon(t.cardBack, 48) : '<span class="pill">AT (normal)</span>') +
      ' <button class="btn l sm" onclick="gUpload(\\'teenpatti\\',\\'cardBack\\',-1)">Upload</button>' +
      (t.cardBack ? ' <button class="btn l sm" onclick="gClear(\\'teenpatti\\',\\'cardBack\\',-1)">Reset</button>' : '') + '</div>' +
      '<div class="wrap"><table class="tbl"><tr><th>Seat</th><th>Picture</th><th>How often it wins</th><th></th></tr>';
    t.seats.forEach(function (s, i) {
      h += '<tr><td><b>' + s.name + '</b></td><td style="text-align:center;cursor:pointer" onclick="gUpload(\\'teenpatti\\',\\'seat\\',' + i + ')">' + (s.icon ? gIcon(s.icon) : '<span class="pill">Letter</span>') +
        '<br><span class="pill" style="font-size:11px">Change</span></td>' +
        '<td>' + gSel('ts_freq' + i, s.freq, FREQS) + '</td>' +
        '<td><button class="btn l sm" onclick="gUpload(\\'teenpatti\\',\\'seat\\',' + i + ')">Picture</button>' +
        (s.icon ? ' <button class="btn l sm" onclick="gClear(\\'teenpatti\\',\\'seat\\',' + i + ')">Reset</button>' : '') + '</td></tr>';
    });
    h += '</table></div><button class="btn g" style="margin-top:12px" onclick="gSave(\\'teenpatti\\')">Save Teen Patti</button>' +
      '<div style="margin-top:16px;padding-top:12px;border-top:1px solid #eee;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>Next result</b> ' +
      gSel('t_next', t.next, [[-1, 'Auto'], [0, 'Seat A'], [1, 'Seat B'], [2, 'Seat C']]) +
      ' <button class="btn r sm" onclick="gNext(\\'teenpatti\\')">Set</button><span class="sub" style="margin:0">One round only, then back to Auto</span></div></div>';
    // ---- stats ----
    h += '<div class="card"><h2>Today (' + esc(d.day) + ')</h2><div class="wrap"><table class="tbl"><tr><th>Game</th><th>Plays</th><th>Chips played</th><th>Chips won</th></tr>' +
      stat('Greedy', 'greedy') + stat('Teen Patti', 'teenpatti') + '</table></div></div>';
    h += '<div class="card"><h2>Top players this week</h2>';
    if (!d.top.length) h += '<div class="empty">No players yet</div>';
    else {
      h += '<div class="wrap"><table class="tbl"><tr><th>#</th><th>Name</th><th>ID</th><th>Chips won</th></tr>';
      d.top.forEach(function (p, i) { h += '<tr><td>' + (i + 1) + '</td><td>' + esc(p.name) + '</td><td>' + esc(p.shortId) + '</td><td>' + fmt(p.win) + '</td></tr>'; });
      h += '</table></div>';
    }
    h += '</div>';
    if (d.log && d.log.length) {
      h += '<div class="card"><h2>Next result used</h2><div class="wrap"><table class="tbl"><tr><th>Game</th><th>Result</th><th>When</th></tr>';
      d.log.forEach(function (l) {
        var nm = l.game === 'greedy' ? (g.items[l.win] ? g.items[l.win].name : l.win) : ('Seat ' + ['A', 'B', 'C'][l.win]);
        h += '<tr><td>' + esc(l.game) + '</td><td>' + esc(String(nm)) + '</td><td>' + esc(when(l.ts)) + '</td></tr>';
      });
      h += '</table></div></div>';
    }
    h += '<input type="file" id="g_file" accept=".png,.webp,.jpg,.jpeg,.svga" style="display:none" onchange="gFile(this)">';
    $('main').innerHTML = h;
    GL = (d.list || []).slice();
    glDraw();
    if (!ME.dev && !ME.gameEdit) {
      $('main').insertAdjacentHTML('afterbegin', '<div class="card" style="background:#fff5e8"><b>View only.</b> <span class="sub">Only the developer can change games.</span></div>');
      Array.prototype.forEach.call(document.querySelectorAll('#main button, #main input, #main select'), function (el) { el.disabled = true; });
    }
  });
}
var GL = [], GLUP = -1;
function glDraw() {
  var h = '';
  if (!GL.length) h = '<div class="empty">No other games yet</div>';
  GL.forEach(function (g, i) {
    h += '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid #eee">' +
      '<span style="width:44px;text-align:center">' + gIcon(g.icon || '🎮', 36) + '</span>' +
      '<input style="width:110px" placeholder="Name" value="' + esc(g.name) + '" oninput="GL[' + i + '].name=this.value">' +
      '<input style="flex:1;min-width:160px" placeholder="https://..." value="' + esc(g.url) + '" oninput="GL[' + i + '].url=this.value">' +
      '<label><input type="checkbox" style="width:auto"' + (g.on !== false ? ' checked' : '') + ' onchange="GL[' + i + '].on=this.checked"> On</label>' +
      '<button class="btn l sm" onclick="glIcon(' + i + ')">Icon</button>' +
      '<button class="btn l sm" onclick="glMove(' + i + ',-1)">Up</button>' +
      '<button class="btn r sm" onclick="GL.splice(' + i + ',1);glDraw()">Remove</button></div>';
  });
  $('glist').innerHTML = h;
}
function glAdd() { GL.push({ name: 'Game', icon: '', url: '', on: true }); glDraw(); }
function glMove(i, d) { var j = i + d; if (j < 0 || j >= GL.length) return; var t = GL[i]; GL[i] = GL[j]; GL[j] = t; glDraw(); }
function glSave() {
  for (var i = 0; i < GL.length; i++) {
    if (String(GL[i].url || '').indexOf('https://') !== 0) { toast('Game ' + (i + 1) + ': link must start with https://'); return; }
  }
  api('game_save', { list: GL }).then(function () { toast('Game list saved'); go('games'); }).catch(function (e) { toast(e.message); });
}
function glIcon(i) { GLUP = i; GUP = null; $('g_file').value = ''; $('g_file').click(); }
function gGive() {
  api('game_give', { shortId: $('gc_id').value, amount: $('gc_amt').value })
    .then(function (d) { toast('Done. Chips now: ' + fmt(d.chips)); $('gc_amt').value = ''; })
    .catch(function (e) { toast(e.message); });
}
function gSaveDaily() {
  api('game_save', { daily: $('gdaily').value }).then(function () { toast('Saved'); }).catch(function (e) { toast(e.message); });
}
function gCollect(game) {
  if (game === 'greedy') {
    var items = GC.greedy.items.map(function (it, i) {
      return { name: $('gi_name' + i).value, icon: it.icon, mult: parseFloat($('gi_mult' + i).value), on: $('gi_on' + i).checked, freq: $('gi_freq' + i).value };
    });
    return { on: $('g_on').checked, roundSec: parseInt($('g_sec').value, 10), level: $('g_level').value, center: GC.greedy.center, items: items };
  }
  var seats = GC.teenpatti.seats.map(function (s, i) { return { name: s.name, icon: s.icon, freq: $('ts_freq' + i).value }; });
  return { on: $('t_on').checked, roundSec: parseInt($('t_sec').value, 10), level: $('t_level').value, mult: parseFloat($('t_mult').value), cardBack: GC.teenpatti.cardBack, seats: seats };
}
function gSave(game) {
  api('game_save', { game: game, config: gCollect(game) }).then(function () { toast('Saved'); go('games'); }).catch(function (e) { toast(e.message); });
}
function gNext(game) {
  var v = parseInt($(game === 'greedy' ? 'g_next' : 't_next').value, 10);
  api('game_next', { game: game, idx: v }).then(function (d) { toast(d.next >= 0 ? 'Next round is set' : 'Back to Auto'); }).catch(function (e) { toast(e.message); });
}
function gUpload(game, what, i) { GLUP = -1; GUP = { game: game, what: what, i: i }; $('g_file').value = ''; $('g_file').click(); }
function gApply(url) {
  var cfg = gCollect(GUP.game);
  if (GUP.what === 'center') cfg.center = url;
  else if (GUP.what === 'cardBack') cfg.cardBack = url;
  else if (GUP.what === 'item') cfg.items[GUP.i].icon = url || GC.greedy.items[GUP.i].icon;
  else if (GUP.what === 'seat') cfg.seats[GUP.i].icon = url;
  return api('game_save', { game: GUP.game, config: cfg }).then(function () { toast('Saved'); go('games'); });
}
function gClear(game, what, i) { GUP = { game: game, what: what, i: i }; gApply('').catch(function (e) { toast(e.message); }); }
function gFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f || (!GUP && GLUP < 0)) return;
  if (!/\\.(png|webp|jpg|jpeg|svga)$/i.test(f.name)) { toast('Only PNG, WEBP, JPG or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name, data: String(r.result) }).then(function (d) {
      if (GLUP >= 0) { GL[GLUP].icon = d.url; GLUP = -1; glDraw(); toast('Icon added. Press Save list'); return; }
      return gApply(d.url);
    })
      .catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}

var UPD = {};
function pAppUpdate() {
  return api('app_update').then(function (d) {
    UPD = d.update || {};
    var h = '<div class="card"><h2>App Update</h2><div class="sub">When you make a new APK: put it online, then set a higher version number here and press Save. ' +
      'Everyone with an older app sees an Update box. Must update hides the Later button.</div>' +
      '<label class="sub">Version number (same as versionCode in build.gradle)</label><input id="upcode" inputmode="numeric" value="' + esc(String(UPD.versionCode || '')) + '">' +
      '<label class="sub">Version name (like 1.1)</label><input id="upname" value="' + esc(UPD.versionName || '') + '">' +
      '<label class="sub">Download link (https://...)</label><input id="upurl" value="' + esc(UPD.url || '') + '">' +
      '<label class="sub">What is new (short)</label><input id="upnotes" maxlength="200" value="' + esc(UPD.notes || '') + '">' +
      '<label style="display:flex;align-items:center;gap:8px;margin:12px 0"><input type="checkbox" id="upforce" style="width:auto"' + (UPD.force ? ' checked' : '') + '> Must update (no Later button)</label>' +
      '<button class="btn g" onclick="saveUpdate()">Save</button></div>';
    $('main').innerHTML = h;
  });
}
function saveUpdate() {
  api('save_update', { versionCode: $('upcode').value, versionName: $('upname').value, url: $('upurl').value,
    notes: $('upnotes').value, force: $('upforce').checked })
    .then(function () { toast('Update saved'); go('appupdate'); }).catch(function (e) { toast(e.message); });
}

function pBanners() {
  return api('app_banners').then(function (d) {
    BANNERS = d.banners || [];
    drawBanners();
  });
}
function drawBanners() {
  var h = '<div class="card"><h2>Banners</h2><div class="sub">Up to 8 banners. They turn one after another on the home page and in the audio room. ' +
    'Use a wide picture (about 1000x360) or a moving SVGA file, max 3 MB. Press Save after changes.</div></div>';
  h += '<div class="card">';
  if (!BANNERS.length) h += '<div class="sub">No banners yet. The app shows its normal banner.</div>';
  BANNERS.forEach(function (b, i) {
    var svga = /\\.svga(\\?|$)/i.test(b.image);
    var pic = svga ? '<div style="width:120px;height:44px;border-radius:8px;background:#f1ecfb;display:flex;align-items:center;justify-content:center;font-weight:700;color:#7a3cd6">SVGA</div>'
      : '<img src="' + esc(b.image) + '" style="width:120px;height:44px;object-fit:cover;border-radius:8px">';
    var kind = b.link === 'shop' ? 'shop' : b.link === 'rewards' ? 'rewards' : b.link ? 'web' : '';
    h += '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 0;border-top:1px solid #eee">' +
      '<b style="width:18px">' + (i + 1) + '</b>' + pic +
      '<select onchange="bnKind(' + i + ',this.value)">' +
      '<option value=""' + (kind === '' ? ' selected' : '') + '>No link</option>' +
      '<option value="shop"' + (kind === 'shop' ? ' selected' : '') + '>Open Shop</option>' +
      '<option value="rewards"' + (kind === 'rewards' ? ' selected' : '') + '>Open Rewards</option>' +
      '<option value="web"' + (kind === 'web' ? ' selected' : '') + '>Web link</option></select>' +
      (kind === 'web' ? '<input style="flex:1;min-width:160px" placeholder="https://..." value="' + esc(b.link) + '" oninput="BANNERS[' + i + '].link=this.value">' : '') +
      '<button class="btn l sm" onclick="bnMove(' + i + ',-1)">Up</button>' +
      '<button class="btn l sm" onclick="bnMove(' + i + ',1)">Down</button>' +
      '<button class="btn r sm" onclick="bnRemove(' + i + ')">Remove</button></div>';
  });
  h += '<div style="display:flex;gap:8px;margin-top:12px">' +
    (BANNERS.length < 8 ? '<button class="btn" onclick="var f=$(&quot;bn_file&quot;);f.value=&quot;&quot;;f.click()">Add banner</button>' : '') +
    '<button class="btn g" onclick="bnSave()">Save</button></div></div>' +
    '<input type="file" id="bn_file" accept=".png,.webp,.jpg,.jpeg,.svga" style="display:none" onchange="bnUpload(this)">';
  $('main').innerHTML = h;
}
function bnKind(i, v) {
  BANNERS[i].link = v === 'web' ? 'https://' : v;
  drawBanners();
}
function bnMove(i, d) {
  var j = i + d;
  if (j < 0 || j >= BANNERS.length) return;
  var t = BANNERS[i]; BANNERS[i] = BANNERS[j]; BANNERS[j] = t;
  drawBanners();
}
function bnRemove(i) { BANNERS.splice(i, 1); drawBanners(); }
function bnUpload(inp) {
  var f = inp.files && inp.files[0];
  if (!f) return;
  if (!/\\.(png|webp|jpg|jpeg|svga)$/i.test(f.name)) { toast('Only PNG, WEBP, JPG or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name, data: String(r.result) }).then(function (d) {
      BANNERS.push({ image: d.url, link: '' });
      drawBanners();
      toast('Added. Press Save');
    }).catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}
function bnSave() {
  for (var i = 0; i < BANNERS.length; i++) {
    var l = BANNERS[i].link;
    if (l && l !== 'shop' && l !== 'rewards' && (l.indexOf('https://') !== 0 || l.length < 12)) { toast('Banner ' + (i + 1) + ': enter a full web link'); return; }
  }
  api('save_banners', { banners: BANNERS }).then(function (d) { BANNERS = d.banners || []; drawBanners(); toast('Banners saved'); })
    .catch(function (e) { toast(e.message); });
}

// ---------- themes ----------
var THEMES = [], THEME_ACTIVE = '', TEDIT = null, TICON_KEY = '';
// ---------- Rocket Box ----------
var RCFG = {}, RLIST = [], RPIC_KEY = '';
function pRockets() {
  return api('rocket_admin').then(function (d) { RCFG = d.config; RLIST = d.list || []; drawRockets(); });
}
function drawRockets() {
  var c = RCFG;
  var num = function (id, label, v, sub) {
    return '<label>' + label + (sub ? ' <small style="color:#888">' + sub + '</small>' : '') + '</label><input id="rk_' + id + '" inputmode="numeric" value="' + esc(String(v)) + '">';
  };
  var pic = function (k, title, sub) {
    var cur = c[k] || '';
    return '<div style="width:96px;text-align:center;font-size:11px"><div onclick="rocketPick(&quot;' + k + '&quot;)" style="width:80px;height:80px;margin:0 auto 4px;border-radius:12px;background:#f1ecfb;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer;border:1px dashed #b9a6ea">' +
      (cur ? (isSvga(cur) ? '<b style="color:#7b2ff7">SVGA</b>' : '<img src="' + esc(cur) + '" style="width:100%;height:100%;object-fit:contain">') : '<span style="font-size:22px;color:#b9a6ea">+</span>') +
      '</div><b>' + title + '</b><div style="color:#888">' + sub + '</div>' +
      (cur ? '<a href="#" onclick="RCFG[&quot;' + k + '&quot;]=&quot;&quot;;rocketSave();return false" style="color:#c0392b">remove</a>' : '') + '</div>';
  };
  var h = '<div class="card"><h2>Rocket Box</h2><div class="sub">A user puts coins in a rocket in a live. When the time ends, people in the room grab the coins: ' +
    'the first gets the most, the last the least. Coins nobody grabs go back to the sender. The rocket also flies over every live room.</div>' +
    '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="rk_on" style="width:auto"' + (c.on ? ' checked' : '') + '> Rocket Box on</label>' +
    '<div class="form">' + num('fee', 'App fee %', c.fee, 'taken from every rocket') + num('minEach', 'Each person gets at least', c.minEach, 'coins') +
    num('minTotal', 'Rocket at least', c.minTotal, 'coins') + num('maxCount', 'Most people in one rocket', c.maxCount, '') +
    num('notifyMin', 'Notification to every phone from', c.notifyMin, 'coins (0 = always)') + '</div>' +
    '<button class="btn" style="width:100%;margin-top:12px" onclick="rocketSave()">Save rules</button></div>';
  h += '<div class="card"><h2>Pictures</h2><div class="sub">Empty = the app&#39;s own rocket. PNG or moving SVGA.</div><div style="display:flex;flex-wrap:wrap;gap:12px">' +
    pic('button', 'Button', 'in the live') + pic('icon', 'Small rocket', 'with the countdown') + pic('anim', 'Open animation', 'full screen SVGA') + '</div>' +
    '<input type="file" id="rk_file" accept="*/*" style="display:none" onchange="rocketFile(this)"></div>';
  h += '<div class="card"><h2>Rockets<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + RLIST.length + '</span></h2><div style="height:10px"></div>';
  if (!RLIST.length) h += '<div class="empty">No rockets yet</div>';
  else {
    h += '<div class="wrap"><table class="tbl"><tr><th>When</th><th>Sent by</th><th>Live</th><th>Coins</th><th>Fee</th><th>Grabbed</th><th>Back</th></tr>';
    RLIST.forEach(function (r) {
      var who = r.who.map(function (w) { return esc(w.name) + ' ' + fmt(w.coins); }).join('<br>') || '-';
      h += '<tr><td>' + esc(when(r.ts)) + '</td><td>' + esc(r.from.name) + '<br><small>ID ' + esc(r.from.shortId || '') + '</small></td><td>' + esc(r.room) + '</td><td>' + fmt(r.total) + '</td><td>' + fmt(r.fee) + '</td>' +
        '<td>' + r.taken + '/' + r.count + '<br><small>' + who + '</small></td><td>' + (r.done ? fmt(r.refund) : 'live') + '</td></tr>';
    });
    h += '</table></div>';
  }
  $('main').innerHTML = h + '</div>';
}
function rocketRead() {
  if (!$('rk_fee')) return;
  ['fee', 'minEach', 'minTotal', 'maxCount', 'notifyMin'].forEach(function (k) { RCFG[k] = $('rk_' + k).value; });
  RCFG.on = $('rk_on').checked;
}
function rocketSave() {
  rocketRead();
  api('rocket_save', { config: RCFG }).then(function (d) { RCFG = d.config; toast('Rocket Box saved'); drawRockets(); })
    .catch(function (e) { toast(e.message); });
}
function rocketPick(k) { rocketRead(); RPIC_KEY = k; var f = $('rk_file'); f.value = ''; f.click(); }
function rocketFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f || !RPIC_KEY) return;
  if (!/[.](png|webp|svga)$/i.test(f.name)) { toast('Only PNG, WEBP or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var k = RPIC_KEY, r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name.toLowerCase(), data: String(r.result) }).then(function (d) { RCFG[k] = d.url; rocketSave(); })
      .catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}

// ---------- Staff & Titles ----------
var TT = { list: [], titles: [], master: false }, TT_PICK = 'Admin';
var TT_COLOR = { 'CEO': '#E8A21C', 'Manager': '#5B6BE8', 'Country Manager': '#3F8FD8', 'Country Admin': '#2C9E8A', 'Super Admin': '#E0336B',
  'Admin': '#7A4CE0', 'Reseller': '#F07A3C', 'CSR': '#20A57A', 'Agency': '#C98A00', 'Official': '#3A7BEA' };
function pTitles() { return api('title_list').then(function (d) { TT = d; drawTitles(); }); }
function ttChip(t) { return '<span style="display:inline-block;padding:3px 10px;border-radius:12px;background:' + (TT_COLOR[t] || '#888') + ';color:#fff;font-size:12px;font-weight:700">' + esc(t) + '</span>'; }
function drawTitles() {
  var can = TT.titles.filter(function (t) { return TT.master || (t !== 'CEO' && t !== 'Manager'); });
  if (can.indexOf(TT_PICK) < 0) TT_PICK = can[0];
  var opts = can.map(function (t) { return '<option' + (t === TT_PICK ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('');
  var needLogin = TT_PICK !== 'Official';
  var h = '<div class="card"><h2>Give a title</h2><div class="sub">The title shows as a badge on the profile, in lives and in chat. ' +
    'Live rooms of these IDs show in Explore &rarr; Official. Fill Gmail and password to also make a dashboard login.</div><div class="form">' +
    '<label>Title</label><select id="tt_title" onchange="TT_PICK=this.value;drawTitles()" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;font-size:15px">' + opts + '</select>' +
    '<label>User ID</label><input id="tt_id" inputmode="numeric" placeholder="10001" oninput="lookupInto(this.value,&quot;tt_who&quot;)"><div id="tt_who" class="sub"></div>' +
    (TT_PICK === 'Agency' ? '<label>Agency name</label><input id="tt_agname" maxlength="30">' : '') +
    (TT_PICK.indexOf('Country') === 0 ? '<label>Country</label><input id="tt_country" maxlength="30" placeholder="Bangladesh">' : '') +
    (needLogin ? '<label>Name</label><input id="tt_name" maxlength="40"><label>Gmail (login)</label><input id="tt_email" placeholder="name@gmail.com">' +
      '<label>Password</label><input id="tt_pass" type="password"><label>Phone</label><input id="tt_phone" maxlength="20">' : '') +
    (needLogin && TT_PICK !== 'Agency' && TT_PICK !== 'Reseller' && TT.master ? '<label>What this dashboard can do</label>' + permBoxes('tt_p_', {}) : '') +
    '</div><button class="btn" style="width:100%;margin-top:12px" onclick="ttSave()">Save</button></div>';
  h += '<div class="card"><h2>Titles</h2>';
  if (!TT.list.length) h += '<div class="empty">No titles yet</div>';
  else {
    h += '<div class="wrap"><table class="tbl"><tr><th>ID</th><th>Name</th><th>Title</th><th></th></tr>';
    TT.list.forEach(function (x) {
      var lock = !TT.master && (x.title === 'CEO' || x.title === 'Manager');
      h += '<tr><td>' + esc(x.shortId || '') + '</td><td>' + esc(x.name || '') + '</td><td>' + ttChip(x.title) + (x.country ? ' <small>' + esc(x.country) + '</small>' : '') + '</td><td>' +
        (lock ? '' : '<a href="#" style="color:#c0392b" onclick="ttRemove(&quot;' + esc(x.shortId || '') + '&quot;);return false">remove</a>') + '</td></tr>';
    });
    h += '</table></div>';
  }
  h += '</div>';
  $('main').innerHTML = h;
}
function lookupInto(v, box) {
  v = String(v || '').trim();
  if (!/^[0-9]{3,12}$/.test(v)) { $(box).textContent = ''; return; }
  api('lookup', { shortId: v }).then(function (d) { $(box).innerHTML = d.found ? '<b style="color:#1FA463">&#10003; ' + esc(d.name || '') + '</b>' : 'Not found'; })
    .catch(function () { $(box).textContent = 'Not found'; });
}
function ttSave() {
  var t = TT_PICK, sid = $('tt_id').value.trim(), v = function (id) { return $(id) ? $(id).value.trim() : ''; };
  if (!sid) { toast('Write the user ID'); return; }
  var email = v('tt_email'), pass = $('tt_pass') ? $('tt_pass').value : '';
  var login = Promise.resolve();
  if (email || pass) {
    var b = { shortId: sid, name: v('tt_name'), email: email, password: pass, phone: v('tt_phone') };
    if (t === 'Agency') { b.agencyName = v('tt_agname'); login = api('create_agency_full', b); }
    else if (t === 'Reseller') login = api('create_reseller_full', b);
    else if (TT.master) { b.perms = readPerms('tt_p_'); login = api('create_subadmin', b); }
  } else if (t === 'Agency') { toast('Agency needs a Gmail and password'); return; }
  login.then(function () { return api('title_save', { shortId: sid, title: t, country: v('tt_country') }); })
    .then(function () { toast('Saved'); return pTitles(); }).catch(function (e) { toast(e.message); });
}
function ttRemove(sid) {
  if (!confirm('Remove the title from ID ' + sid + '?')) return;
  api('title_remove', { shortId: sid }).then(function () { toast('Removed'); return pTitles(); }).catch(function (e) { toast(e.message); });
}

// ---------- Star Bonus ----------
var SB = { on: false, steps: [], off: [], giftMin: 1000, gameMin: 5000 };
function pStar() { return api('star_admin').then(function (d) { SB = d; drawStar(); }); }
function drawStar() {
  var h = '<div class="card"><h2>Star Bonus</h2><div class="sub">Gift coins a host gets in one day (resets at 12 midnight). When a star is reached the bonus goes to the host Income by itself. This is apart from Rewards.</div>' +
    '<label style="display:flex;align-items:center;gap:10px;margin:12px 0"><input type="checkbox" id="sb_on" style="width:20px;height:20px"' + (SB.on ? ' checked' : '') + '> <b>Star Bonus ON</b></label>' +
    '<div class="wrap"><table class="tbl"><tr><th>Star</th><th>Gift coins in a day</th><th>Bonus coins</th><th></th></tr>';
  SB.steps.forEach(function (x, i) {
    h += '<tr><td><b>' + (i + 1) + '</b></td><td><input id="sb_n' + i + '" inputmode="numeric" value="' + esc(String(x.need)) + '" style="width:120px"></td>' +
      '<td><input id="sb_b' + i + '" inputmode="numeric" value="' + esc(String(x.bonus)) + '" style="width:100px"></td>' +
      '<td><a href="#" style="color:#c0392b" onclick="sbRead();SB.steps.splice(' + i + ',1);drawStar();return false">remove</a></td></tr>';
  });
  h += '</table></div><button class="btn" style="width:100%;margin-top:8px;background:#888" onclick="sbAdd()">+ Add star</button>' +
    '<div class="form" style="margin-top:12px"><label>No Star Bonus for these IDs <small style="color:#888">(comma between IDs)</small></label>' +
    '<input id="sb_off" value="' + esc(SB.off.map(function (p) { return p.shortId || ''; }).join(', ')) + '"></div></div>';
  h += '<div class="card"><h2>Explore broadcast</h2><div class="form"><label>Show gifts from (coins)</label><input id="sb_gm" inputmode="numeric" value="' + SB.giftMin + '">' +
    '<label>Show game wins from (chips)</label><input id="sb_gg" inputmode="numeric" value="' + SB.gameMin + '"></div></div>' +
    '<button class="btn" style="width:100%" onclick="sbSave()">Save</button>';
  $('main').innerHTML = h;
}
function sbRead() {
  SB.steps = SB.steps.map(function (x, i) { return { need: $('sb_n' + i) ? $('sb_n' + i).value : x.need, bonus: $('sb_b' + i) ? $('sb_b' + i).value : x.bonus }; });
  SB.on = $('sb_on').checked;
}
function sbAdd() { sbRead(); var last = SB.steps.length ? parseInt(SB.steps[SB.steps.length - 1].need, 10) || 0 : 0; SB.steps.push({ need: last + 100000, bonus: 0 }); drawStar(); }
function sbSave() {
  sbRead();
  var ids = $('sb_off').value.split(/[ ,]+/).filter(function (x) { return x; });
  api('star_save', { on: SB.on, steps: SB.steps, offIds: ids, giftMin: $('sb_gm').value, gameMin: $('sb_gg').value })
    .then(function () { toast('Saved'); return pStar(); }).catch(function (e) { toast(e.message); });
}

// ---------- VIP & Badges ----------
var VB = { steps: [], images: {}, manual: [], badges: [] }, VB_PIC = '', VB_BEDIT = null;
function pVipBadge() {
  return api('vip_admin').then(function (d) { VB = d; drawVipBadge(); });
}
function drawVipBadge() {
  var h = '<div class="card"><h2>VIP by recharge</h2><div class="sub">A user gets the VIP when all coins recharged to the ID (from coin traders and Add Coins) reach the number. ' +
    'A VIP bought in the Store or given here wins if it is higher.</div><div class="form">';
  VB.steps.forEach(function (v, i) {
    var img = VB.images[String(i + 1)] || '';
    h += '<label>VIP ' + (i + 1) + ' <small style="color:#888">total recharge coins</small></label>' +
      '<div style="display:flex;gap:8px;align-items:center"><input id="vb_s' + i + '" inputmode="numeric" value="' + esc(String(v)) + '" style="flex:1">' +
      '<div onclick="vbPick(' + (i + 1) + ')" title="VIP picture" style="width:44px;height:44px;border-radius:10px;background:#f1ecfb;border:1px dashed #b9a6ea;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer">' +
      (img ? (isSvga(img) ? '<b style="font-size:10px;color:#7b2ff7">SVGA</b>' : '<img src="' + esc(img) + '" style="width:100%;height:100%;object-fit:contain">') : '<span style="color:#b9a6ea">+</span>') + '</div>' +
      (img ? '<a href="#" onclick="delete VB.images[&quot;' + (i + 1) + '&quot;];vbSave();return false" style="color:#c0392b;font-size:12px">x</a>' : '') + '</div>';
  });
  h += '</div><div style="display:flex;gap:8px;margin-top:12px"><button class="btn" style="flex:1" onclick="vbAdd()">+ Add VIP level</button>' +
    (VB.steps.length > 1 ? '<button class="btn" style="flex:1;background:#888" onclick="vbRemove()">- Remove last</button>' : '') + '</div>' +
    '<button class="btn" style="width:100%;margin-top:8px" onclick="vbSave()">Save VIP levels</button></div>';
  h += '<div class="card"><h2>Give VIP to an ID</h2><div class="form"><label>User ID</label><input id="vb_gid" inputmode="numeric" placeholder="10001">' +
    '<label>VIP level <small style="color:#888">0 = take back</small></label><input id="vb_glv" inputmode="numeric" value="1"></div>' +
    '<button class="btn" style="width:100%;margin-top:12px" onclick="vbGive()">Save</button>';
  if (VB.manual.length) {
    h += '<div class="wrap" style="margin-top:12px"><table class="tbl"><tr><th>ID</th><th>Name</th><th>VIP</th><th></th></tr>';
    VB.manual.forEach(function (m) {
      h += '<tr><td>' + esc(m.shortId || '') + '</td><td>' + esc(m.name || '') + '</td><td>VIP ' + m.level + '</td>' +
        '<td><a href="#" onclick="vbGiveTo(&quot;' + esc(m.shortId || '') + '&quot;,0);return false" style="color:#c0392b">take back</a></td></tr>';
    });
    h += '</table></div>';
  }
  h += '</div>';
  h += '<div class="card"><h2>Badges</h2><div class="sub">Make a badge (name + picture), then give it to any ID. It shows next to the name and on the profile Honor tab.</div>' +
    '<div class="form"><label>Badge name</label><input id="vb_bname" maxlength="20" placeholder="Top Fan" value="' + esc(VB_BEDIT ? VB_BEDIT.name : '') + '"></div>' +
    '<div style="display:flex;gap:8px;align-items:center;margin-top:8px"><div onclick="vbPick(&quot;badge&quot;)" style="width:56px;height:56px;border-radius:12px;background:#f1ecfb;border:1px dashed #b9a6ea;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer">' +
    (VB_BEDIT && VB_BEDIT.image ? (isSvga(VB_BEDIT.image) ? '<b style="font-size:10px;color:#7b2ff7">SVGA</b>' : '<img src="' + esc(VB_BEDIT.image) + '" style="width:100%;height:100%;object-fit:contain">') : '<span style="color:#b9a6ea">+</span>') +
    '</div><small style="color:#888">Badge picture (PNG, WEBP or SVGA)</small></div>' +
    '<button class="btn" style="width:100%;margin-top:12px" onclick="vbBadgeSave()">' + (VB_BEDIT && VB_BEDIT.id ? 'Save badge' : '+ Make badge') + '</button>' +
    (VB_BEDIT && VB_BEDIT.id ? '<button class="btn" style="width:100%;margin-top:8px;background:#888" onclick="VB_BEDIT=null;drawVipBadge()">Cancel</button>' : '');
  if (!VB.badges.length) h += '<div class="empty">No badges yet</div>';
  else {
    h += '<div class="wrap" style="margin-top:12px"><table class="tbl"><tr><th>Badge</th><th>Given to</th><th></th></tr>';
    VB.badges.forEach(function (b) {
      var pic = b.image ? (isSvga(b.image) ? '<b style="color:#7b2ff7">SVGA</b>' : '<img src="' + esc(b.image) + '" style="width:36px;height:36px;object-fit:contain;vertical-align:middle">') : '';
      var who = b.who.map(function (w) {
        return esc(w.name || '') + ' <small>ID ' + esc(w.shortId || '') + '</small> <a href="#" onclick="vbBadgeGive(&quot;' + b.id + '&quot;,&quot;' + esc(w.shortId || '') + '&quot;,false);return false" style="color:#c0392b">x</a>';
      }).join('<br>') || '-';
      h += '<tr><td>' + pic + ' <b>' + esc(b.name) + '</b></td><td>' + who + '<div style="display:flex;gap:6px;margin-top:6px"><input id="vb_to_' + b.id + '" inputmode="numeric" placeholder="User ID" style="flex:1;min-width:70px">' +
        '<button class="btn" onclick="vbBadgeGive(&quot;' + b.id + '&quot;,$(&quot;vb_to_' + b.id + '&quot;).value,true)">Give</button></div></td>' +
        '<td><a href="#" onclick="vbBadgeEdit(&quot;' + b.id + '&quot;);return false">edit</a><br><a href="#" onclick="vbBadgeDel(&quot;' + b.id + '&quot;);return false" style="color:#c0392b">delete</a></td></tr>';
    });
    h += '</table></div>';
  }
  h += '<input type="file" id="vb_file" accept="*/*" style="display:none" onchange="vbFile(this)"></div>';
  $('main').innerHTML = h;
}
function vbRead() {
  VB.steps = VB.steps.map(function (v, i) { var el = $('vb_s' + i); return el ? el.value : v; });
  var bn = $('vb_bname');
  if (bn) { VB_BEDIT = VB_BEDIT || { id: '', name: '', image: '' }; VB_BEDIT.name = bn.value; }
}
function vbAdd() { vbRead(); var last = parseInt(VB.steps[VB.steps.length - 1], 10) || 0; VB.steps.push(last + 100000); drawVipBadge(); }
function vbRemove() { vbRead(); if (VB.steps.length > 1) VB.steps.pop(); drawVipBadge(); }
function vbSave() {
  vbRead();
  api('vip_save', { steps: VB.steps, images: VB.images }).then(function (d) { VB.steps = d.steps; VB.images = d.images; toast('VIP levels saved'); drawVipBadge(); })
    .catch(function (e) { toast(e.message); });
}
function vbGiveTo(id, lv) {
  api('vip_give', { shortId: String(id).trim(), level: lv }).then(function () { toast('Saved'); return pVipBadge(); })
    .catch(function (e) { toast(e.message); });
}
function vbGive() { vbGiveTo($('vb_gid').value, $('vb_glv').value); }
function vbBadgeSave() {
  vbRead();
  var b = VB_BEDIT || {};
  if (!String(b.name || '').trim()) { toast('Write the badge name'); return; }
  api('badge_save', { id: b.id || '', name: b.name, image: b.image || '' }).then(function () { VB_BEDIT = null; toast('Badge saved'); return pVipBadge(); })
    .catch(function (e) { toast(e.message); });
}
function vbBadgeEdit(id) {
  var b = VB.badges.filter(function (x) { return x.id === id; })[0];
  if (b) { VB_BEDIT = { id: b.id, name: b.name, image: b.image }; drawVipBadge(); }
}
function vbBadgeDel(id) {
  if (!confirm('Delete this badge from everyone?')) return;
  api('badge_delete', { id: id }).then(function () { toast('Deleted'); return pVipBadge(); }).catch(function (e) { toast(e.message); });
}
function vbBadgeGive(id, sid, on) {
  sid = String(sid || '').trim();
  if (!sid) { toast('Write the user ID'); return; }
  api('badge_give', { id: id, shortId: sid, on: on }).then(function () { toast(on ? 'Badge given' : 'Badge taken back'); return pVipBadge(); })
    .catch(function (e) { toast(e.message); });
}
function vbPick(k) { vbRead(); VB_PIC = String(k); var f = $('vb_file'); f.value = ''; f.click(); }
function vbFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f || !VB_PIC) return;
  if (!/[.](png|webp|svga)$/i.test(f.name)) { toast('Only PNG, WEBP or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var k = VB_PIC, r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name.toLowerCase(), data: String(r.result) }).then(function (d) {
      if (k === 'badge') { VB_BEDIT = VB_BEDIT || { id: '', name: '', image: '' }; VB_BEDIT.image = d.url; drawVipBadge(); }
      else { VB.images[k] = d.url; vbSave(); }
    }).catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}

function pThemes() {
  return Promise.all([api('theme_list'), api('rank_look').catch(function () { return { look: {} }; })]).then(function (r) {
    var d = r[0];
    THEMES = d.themes || [];
    THEME_ACTIVE = d.active || '';
    RLOOK = r[1].look || {};
    drawThemes();
  });
}
var RLOOK = {}, RLOOK_KEY = '';
function rankLookCard() {
  var slot = function (k, title, sub) {
    var cur = RLOOK[k] || '';
    return '<div style="width:90px;text-align:center;font-size:11px">' +
      '<div onclick="rankPick(&quot;' + k + '&quot;)" style="width:80px;height:' + (k === 'bg' ? 140 : 80) + 'px;margin:0 auto 4px;border-radius:12px;background:#f1ecfb;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer;border:1px dashed #b9a6ea">' +
      (cur ? (isSvga(cur) ? '<b style="color:#7b2ff7">SVGA</b>' : '<img src="' + esc(cur) + '" style="width:100%;height:100%;object-fit:' + (k === 'bg' ? 'cover' : 'contain') + '">') : '<span style="font-size:22px;color:#b9a6ea">+</span>') +
      '</div><b>' + title + '</b><div style="color:#888">' + sub + '</div>' +
      (cur ? '<a href="#" onclick="RLOOK[&quot;' + k + '&quot;]=&quot;&quot;;rankLookSave();return false" style="color:#c0392b">remove</a>' : '') + '</div>';
  };
  return '<div class="card"><h2>Ranking page</h2><div class="sub">Background picture and the frames of TOP 1, TOP 2 and TOP 3. ' +
    'Frames: PNG with a see-through middle, or moving SVGA. Empty = the app&#39;s own golden design.</div>' +
    '<div style="display:flex;flex-wrap:wrap;gap:12px">' + slot('bg', 'Background', 'tall picture') + slot('f1', 'TOP 1 frame', 'gold') +
    slot('f2', 'TOP 2 frame', 'silver') + slot('f3', 'TOP 3 frame', 'bronze') + '</div>' +
    '<input type="file" id="rk_file" accept="*/*" style="display:none" onchange="rankFile(this)"></div>';
}
function rankPick(k) { RLOOK_KEY = k; var f = $('rk_file'); f.value = ''; f.click(); }
function rankFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f || !RLOOK_KEY) return;
  var k = RLOOK_KEY;
  if (k === 'bg') {
    if (!/^image[/]/.test(f.type) && !/[.](png|jpg|jpeg|webp)$/i.test(f.name)) { toast('Choose a picture'); return; }
    toast('Preparing picture...');
    var img = new Image(), url = URL.createObjectURL(f);
    img.onload = function () {
      var w = Math.min(1080, img.width), h = Math.round(img.height * w / img.width);
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      toast('Uploading...');
      api('upload_asset', { name: 'rankbg.jpg', data: c.toDataURL('image/jpeg', 0.85) }).then(function (d) {
        RLOOK.bg = d.url; rankLookSave();
      }).catch(function (e) { toast(e.message); });
    };
    img.onerror = function () { toast('Could not open this picture'); };
    img.src = url;
    return;
  }
  if (!/[.](png|webp|svga)$/i.test(f.name)) { toast('Only PNG, WEBP or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name.toLowerCase(), data: String(r.result) }).then(function (d) {
      RLOOK[k] = d.url; rankLookSave();
    }).catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}
function rankLookSave() {
  api('rank_look_save', { look: RLOOK }).then(function (d) { RLOOK = d.look; toast('Ranking page saved'); drawThemes(); })
    .catch(function (e) { toast(e.message); });
}
function themeCard(id, name, bg, dim, count) {
  var on = THEME_ACTIVE === id;
  var pic = bg ? '<img src="' + esc(bg) + '" style="width:100%;height:100%;object-fit:cover">' :
    '<div style="width:100%;height:100%;background:#100920"></div>';
  return '<div class="rank" style="align-items:center;' + (on ? 'outline:2px solid #7b2ff7;border-radius:12px;padding:8px' : '') + '">' +
    '<div style="width:54px;height:96px;border-radius:10px;overflow:hidden;position:relative;flex-shrink:0">' + pic +
    (dim ? '<div style="position:absolute;inset:0;background:rgba(0,0,0,' + (dim / 100) + ')"></div>' : '') + '</div>' +
    '<div class="who"><div>' + esc(name) + (on ? ' <span class="pill st-on">IN USE</span>' : '') + '</div><small>' +
    (bg ? 'Background picture' : 'Normal dark background') + (count ? ' &middot; ' + count + ' icons' : '') + '</small></div>' +
    '<div class="acts" style="flex-direction:column;gap:6px">' +
    (on ? '' : '<button class="btn g sm" onclick="themeUse(&quot;' + id + '&quot;)">Use</button>') +
    (id ? '<button class="btn l sm" onclick="themeEdit(&quot;' + id + '&quot;)">Edit</button><button class="btn r sm" onclick="themeDel(&quot;' + id + '&quot;)">Delete</button>' : '') +
    '</div></div>';
}
function drawThemes() {
  var h = '<div class="card"><h2>Themes</h2><div class="sub">A theme changes the background picture and icons of the app for everyone. ' +
    'Tap Use and every phone shows it the next time a page opens. No app update needed.</div>' +
    '<button class="btn" onclick="themeNew()">+ New theme</button></div>';
  if (TEDIT) h += themeForm();
  h += '<div class="card"><h2>All themes</h2><div style="height:10px"></div>';
  h += themeCard('', 'Default (normal)', '', 0, 0);
  THEMES.forEach(function (t) { h += themeCard(t.id, t.name, t.bg, t.dim || 0, Object.keys(t.icons || {}).length); });
  h += '</div>';
  h += rankLookCard();
  h += '<input type="file" id="th_file" accept="image/*,.svga" style="display:none" onchange="themeIconFile(this)">' +
    '<input type="file" id="th_bgfile" accept="image/*" style="display:none" onchange="themeBgFile(this)">';
  $('main').innerHTML = h;
}
function themeForm() {
  var e = TEDIT, icons = e.icons || {};
  var h = '<div class="card"><h2>' + (e.id ? 'Edit theme' : 'New theme') + '</h2><div class="form">' +
    '<label>Theme name</label><input id="th_name" value="' + esc(e.name || '') + '" placeholder="Pink Dream">' +
    '<label>Background picture (tall, like a phone screen; big pictures are made smaller before upload)</label>' +
    '<div style="display:flex;gap:10px;align-items:flex-start">' +
    '<div id="th_prev" style="width:90px;height:160px;border-radius:12px;overflow:hidden;background:#100920;position:relative;flex-shrink:0">' +
    (e.bg ? '<img src="' + esc(e.bg) + '" style="width:100%;height:100%;object-fit:cover">' : '') +
    '<div id="th_dimbox" style="position:absolute;inset:0;background:rgba(0,0,0,' + ((e.dim || 0) / 100) + ')"></div></div>' +
    '<div style="flex:1"><button class="btn sm" onclick="$(&quot;th_bgfile&quot;).value=&quot;&quot;;$(&quot;th_bgfile&quot;).click()">Upload picture</button>' +
    (e.bg ? ' <button class="btn l sm" onclick="themeRead();TEDIT.bg=&quot;&quot;;drawThemes()">Remove</button>' : '') +
    '<label style="margin-top:10px">Darkness (so text is easy to read): <b id="th_dimv">' + (e.dim || 0) + '%</b></label>' +
    '<input id="th_dim" type="range" min="0" max="80" step="5" value="' + (e.dim || 0) + '" oninput="$(&quot;th_dimv&quot;).textContent=this.value+&quot;%&quot;;$(&quot;th_dimbox&quot;).style.background=&quot;rgba(0,0,0,&quot;+(this.value/100)+&quot;)&quot;" style="width:100%"></div></div>' +
    '<label style="margin-top:14px">Icons for this theme (optional, PNG or moving SVGA). Empty = the normal icon.</label>';
  ICON_GROUPS.forEach(function (g) {
    h += '<div style="font-size:13px;font-weight:600;margin:10px 0 4px">' + esc(g[0]) + '</div><div style="display:flex;flex-wrap:wrap;gap:8px">';
    g[1].forEach(function (it) {
      var cur = icons[it[0]];
      h += '<div style="width:64px;text-align:center;font-size:10px">' +
        '<div onclick="themePickIcon(&quot;' + it[0] + '&quot;)" style="width:52px;height:52px;margin:0 auto 3px;border-radius:12px;background:#f1ecfb;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer;border:1px dashed #b9a6ea">' +
        (cur ? (isSvga(cur) ? '<b style="font-size:10px;color:#7b2ff7">SVGA</b>' : '<img src="' + esc(cur) + '" style="width:44px;height:44px;object-fit:contain">') : '<span style="font-size:20px;color:#b9a6ea">+</span>') +
        '</div>' + esc(it[1]) + (cur ? '<div><a href="#" onclick="themeRead();delete TEDIT.icons[&quot;' + it[0] + '&quot;];drawThemes();return false" style="color:#c0392b">remove</a></div>' : '') + '</div>';
    });
    h += '</div>';
  });
  h += '</div><div class="row2" style="margin-top:14px"><button class="btn l" onclick="TEDIT=null;drawThemes()">Cancel</button>' +
    '<button class="btn" onclick="themeSave()">' + (e.id ? 'Save changes' : 'Save theme') + '</button></div></div>';
  return h;
}
function themeNew() { TEDIT = { name: '', bg: '', dim: 20, icons: {} }; drawThemes(); window.scrollTo(0, 0); }
function themeEdit(id) {
  var t = THEMES.filter(function (x) { return x.id === id; })[0];
  if (!t) return;
  TEDIT = JSON.parse(JSON.stringify(t)); TEDIT.icons = TEDIT.icons || {};
  drawThemes(); window.scrollTo(0, 0);
}
function themeRead() {
  if (!TEDIT || !$('th_name')) return;
  TEDIT.name = $('th_name').value;
  TEDIT.dim = parseInt($('th_dim').value, 10) || 0;
}
// big photos are made 1080 px wide JPG in the browser, so they stay under the 3 MB upload limit
function themeBgFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f) return;
  themeRead();
  toast('Preparing picture...');
  var img = new Image(), url = URL.createObjectURL(f);
  img.onload = function () {
    var w = Math.min(1080, img.width), h = Math.round(img.height * w / img.width);
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    var data = c.toDataURL('image/jpeg', 0.85);
    toast('Uploading...');
    api('upload_asset', { name: 'theme.jpg', data: data }).then(function (d) {
      TEDIT.bg = d.url; toast('Picture uploaded'); drawThemes();
    }).catch(function (e) { toast(e.message); });
  };
  img.onerror = function () { toast('Could not open this picture'); };
  img.src = url;
}
function themePickIcon(key) { themeRead(); TICON_KEY = key; var f = $('th_file'); f.value = ''; f.click(); }
function themeIconFile(inp) {
  var f = inp.files && inp.files[0];
  if (!f || !TICON_KEY) return;
  if (!/[.](png|webp|jpg|jpeg|svga)$/i.test(f.name)) { toast('Only PNG, WEBP, JPG or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var key = TICON_KEY, r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name.toLowerCase(), data: String(r.result) }).then(function (d) {
      TEDIT.icons[key] = d.url; toast('Icon added'); drawThemes();
    }).catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}
function themeSave() {
  themeRead();
  if (!TEDIT.name.trim()) { toast('Enter a theme name'); return; }
  api('theme_save', { theme: TEDIT }).then(function () { toast('Theme saved'); TEDIT = null; go('themes'); })
    .catch(function (e) { toast(e.message); });
}
function themeUse(id) {
  api('theme_use', { id: id }).then(function () { toast(id ? 'Theme in use for everyone' : 'Default theme in use'); go('themes'); })
    .catch(function (e) { toast(e.message); });
}
function themeDel(id) {
  var t = THEMES.filter(function (x) { return x.id === id; })[0];
  ask('Delete the theme ' + (t ? t.name : '') + '?', '', function () {
    api('theme_delete', { id: id }).then(function () { toast('Theme deleted'); go('themes'); })
      .catch(function (e) { toast(e.message); });
  });
}

// ---------- app icons ----------
var ICON_GROUPS = [
  ["Logo", [["logo", "Login logo", "AT"]]],
  ["Bottom bar", [["nav_home", "Home", "&#127968;"], ["nav_live", "Live", "&#128250;"], ["nav_golive", "Go Live", "&#9654;"], ["nav_message", "Message", "&#128172;"], ["nav_me", "Me", "&#128100;"]]],
  ["Home top", [["top_search", "Search", "&#128269;"], ["top_ranking", "Ranking", "&#127942;"]]],
  ["Profile menu", [["menu_agency", "Agency", "img:agency"], ["menu_wallet", "Wallet", "img:wallet"], ["menu_transfer", "Transfer", "img:transfer"], ["menu_rewards", "Rewards", "img:rewards"], ["menu_shop", "Shop", "img:shop"], ["menu_analytics", "Analytics", "img:analytics"], ["menu_level", "Level", "img:level"], ["menu_ranking", "Ranking", "img:ranking"], ["menu_invite", "Invite", "img:invite"], ["menu_host", "Be host", "img:host"], ["menu_help", "Help", "img:help"], ["menu_recharge", "Recharge", "img:recharge"], ["menu_history", "History", "img:history"], ["menu_cp", "CP", "img:cp"], ["menu_posts", "Posts", "img:posts"], ["menu_game", "Game", "img:game"]]],
  ["Video live room", [["live_chat", "Chat", "&#128172;"], ["live_game", "Game", "&#127918;"], ["live_join", "Join / Invite", "&#128101;"], ["live_gift", "Gift", "&#127873;"], ["live_more", "More", "&#8943;"], ["live_seats", "Guest seats (host)", "&#9638;"], ["live_mini", "Minimize", "&#8211;"]]],
  ["Audio live room", [["room_chat", "Chat", "&#128172;"], ["room_mic", "Mic on", "&#127908;"], ["room_mic_off", "Mic off", "&#128263;"], ["room_people", "People", "&#128101;"], ["room_gift", "Gift", "&#127873;"], ["room_youtube", "YouTube", "&#9654;"], ["room_more", "More", "&#8943;"]]]
];
var ICONS = {}, ICON_KEY = '';
function pIcons() {
  return api('app_icons').then(function (d) {
    ICONS = d.icons || {};
    var h = '<div class="card"><h2>App Icons</h2><div class="sub">Upload a PNG, WEBP or JPG picture, or a moving SVGA file (square, 256x256 or bigger, max 3 MB). ' +
      'Every phone shows it the next time the app opens. Reset brings back the normal icon. The phone home-screen icon changes only with an app update.</div></div>';
    ICON_GROUPS.forEach(function (g) {
      h += '<div class="card"><h2>' + esc(g[0]) + '</h2>';
      g[1].forEach(function (it) {
        var key = it[0], cur = ICONS[key];
        var def = it[2].indexOf('img:') === 0
          ? '<img src="https://atclive-token-server.vercel.app/api/icons?i=' + it[2].slice(4) + '" style="width:40px;height:40px;object-fit:contain">'
          : '<span style="font-size:24px;font-weight:700;color:#7a3cd6">' + it[2] + '</span>';
        var pic = cur ? '<img src="' + esc(cur) + '" style="width:40px;height:40px;object-fit:contain">' : def;
        h += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid #eee">' +
          '<div style="width:48px;height:48px;border-radius:12px;background:#f1ecfb;display:flex;align-items:center;justify-content:center;overflow:hidden">' + pic + '</div>' +
          '<div style="flex:1"><b style="font-size:14px">' + esc(it[1]) + '</b><div class="sub" style="margin:0">' + (cur ? 'Custom' : 'Normal icon') + '</div></div>' +
          '<button class="btn" onclick="pickIcon(&quot;' + key + '&quot;)">Upload</button>' +
          (cur ? '<button class="btn l" onclick="resetIcon(&quot;' + key + '&quot;)">Reset</button>' : '') +
          '</div>';
      });
      h += '</div>';
    });
    h += '<input type="file" id="icon_file" accept=".png,.webp,.jpg,.jpeg,.svga" style="display:none" onchange="uploadIcon(this)">';
    $('main').innerHTML = h;
  });
}
function pickIcon(key) { ICON_KEY = key; var f = $('icon_file'); f.value = ''; f.click(); }
function uploadIcon(inp) {
  var f = inp.files && inp.files[0];
  if (!f || !ICON_KEY) return;
  if (!/\\.(png|webp|jpg|jpeg|svga)$/i.test(f.name)) { toast('Only PNG, WEBP, JPG or SVGA'); return; }
  if (f.size > 3000000) { toast('File is too big (max 3 MB)'); return; }
  var key = ICON_KEY, r = new FileReader();
  toast('Uploading...');
  r.onload = function () {
    api('upload_asset', { name: f.name, data: String(r.result) })
      .then(function (d) { return api('set_app_icon', { key: key, url: d.url }); })
      .then(function () { toast('Icon saved'); go('icons'); })
      .catch(function (e) { toast(e.message); });
  };
  r.readAsDataURL(f);
}
function resetIcon(key) {
  api('reset_app_icon', { key: key }).then(function () { toast('Normal icon back'); go('icons'); })
    .catch(function (e) { toast(e.message); });
}

// ---------- rewards ----------
var RLIST = [];
function pRewards() {
  return api('rewards').then(function (d) {
    var c = d.config || {}, dl = c.daily || {}, lv = c.live || {}, au = c.audio || {};
    RLIST = d.users || [];
    var blocked = RLIST.filter(function (p) { return p.rewardBlocked; }).length;
    var h = '<div class="card"><div class="stats">' +
      '<div class="stat" style="background:#e8f9f2"><div class="ico" style="background:linear-gradient(135deg,#34d399,#0f9b6e)">&#127873;</div><div><b>' + fmt(d.paid) + '</b><span>Coins given as rewards</span></div></div>' +
      '<div class="stat" style="background:#fde8e8"><div class="ico" style="background:linear-gradient(135deg,#f87171,#c0392b)">&#128683;</div><div><b>' + blocked + '</b><span>IDs with reward off</span></div></div>' +
      '</div></div>';
    h += rewardCard('daily', '&#128197; Daily Check-in', 'User opens the app once a day and gets coins', dl, false);
    h += rewardCard('live', '&#127909; Video Live Reward', 'Host gets coins once a day when the video lives of the day add up to the time below', lv, true);
    h += rewardCard('audio', '&#127908; Audio Live Reward', 'Host gets coins once a day when the audio lives of the day add up to the time below', au, true);
    h += '<div class="card"><h2>Reward per ID</h2><div class="sub">Turn the switch off for any ID that should not get rewards (fake or test IDs)</div>' +
      '<div class="bar"><input id="rq" placeholder="Search by ID or name"></div><div id="rtbl"></div></div>';
    $('main').innerHTML = h;
    $('rq').addEventListener('input', rewardTable);
    rewardTable();
  });
}
function rewardCard(kind, title, sub, cfg, withMinutes) {
  var on = cfg.on === true;
  return '<div class="card"><h2>' + title + '<span class="pill ' + (on ? 'st-on' : 'st-off') + '" style="margin-left:auto">' + (on ? 'Active' : 'Off') + '</span></h2>' +
    '<div class="sub">' + sub + '</div><div class="form">' +
    '<label>Reward amount (coins)</label><input id="ra_' + kind + '" inputmode="numeric" value="' + (cfg.amount || '') + '" placeholder="Type coins">' +
    (withMinutes ? '<label>Live time needed (minutes)</label><input id="rm_' + kind + '" inputmode="numeric" value="' + (cfg.minutes || '') + '" placeholder="Type minutes">' : '') +
    '</div><div style="display:flex;align-items:center;gap:10px;margin-top:14px"><span style="font-size:13px">Active</span>' +
    '<label class="sw"><input type="checkbox" id="ro_' + kind + '"' + (on ? ' checked' : '') + '><span></span></label>' +
    (ME.role === 'master' ? '<button class="btn" style="margin-left:auto" onclick="saveReward(&quot;' + kind + '&quot;)">Save</button>' : '<span class="sub" style="margin:0 0 0 auto">Owner only</span>') + '</div></div>';
}
function saveReward(kind) {
  var amount = $('ra_' + kind).value.trim();
  if (!amount) { toast('Enter the reward amount'); return; }
  var data = { kind: kind, amount: amount, on: $('ro_' + kind).checked };
  if ($('rm_' + kind)) data.minutes = $('rm_' + kind).value.trim();
  api('save_reward', data).then(function () { toast(data.on ? 'Reward active' : 'Reward off'); go('rewards'); })
    .catch(function (e) { toast(e.message); });
}
function rewardTable() {
  var q = $('rq').value.trim().toLowerCase();
  var rows = RLIST.filter(function (p) {
    return !q || String(p.shortId).indexOf(q) >= 0 || String(p.name).toLowerCase().indexOf(q) >= 0;
  });
  if (!rows.length) { $('rtbl').innerHTML = '<div class="empty">No users found</div>'; return; }
  var h = '';
  rows.forEach(function (p) {
    var id = esc(p.shortId);
    h += '<div class="rank"><div class="av" style="width:32px;height:32px;font-size:12px">' + initials(p.name) + '</div>' +
      '<div class="who"><div>' + esc(p.name) + roleTags(p) + '</div><small>ID ' + id + ' &middot; ' + (p.rewardBlocked ? 'Reward off' : 'Reward on') + '</small></div>' +
      '<label class="sw"><input type="checkbox"' + (p.rewardBlocked ? '' : ' checked') + ' onchange="rewardBlock(&quot;' + id + '&quot;,this)"><span></span></label></div>';
  });
  $('rtbl').innerHTML = h;
}
function rewardBlock(shortId, el) {
  var allow = el.checked;
  api('set_reward_block', { shortId: shortId, on: !allow }).then(function () {
    RLIST.forEach(function (p) { if (String(p.shortId) === shortId) p.rewardBlocked = !allow; });
    rewardTable();
    toast(allow ? 'Reward on for ID ' + shortId : 'Reward off for ID ' + shortId);
  }).catch(function (e) { el.checked = !allow; toast(e.message); });
}
function pTx() {
  return api('tx').then(function (d) {
    var h = '<div class="card"><h2>Coin history</h2><div class="sub">Last 100 coin movements</div>';
    if (!d.tx.length) h += '<div class="empty">No transactions found</div>';
    else {
      h += '<div class="wrap"><table class="tbl"><tr><th>Type</th><th>From</th><th>To</th><th>Coins</th><th>Date</th></tr>';
      d.tx.forEach(function (t) {
        var neg = t.type === 'admin_remove' || t.type === 'store_buy';
        var col = neg ? '#d64545' : '#1d9e75';
        h += '<tr><td>' + esc(TX_NAMES[t.type] || t.type) + '</td><td>' + esc(t.from) + '</td><td>' + esc(t.to) + '</td>' +
          '<td style="color:' + col + ';font-weight:600">' + (neg ? '-' : '+') + fmt(t.amount) + '</td><td>' + esc(when(t.ts)) + '</td></tr>';
      });
      h += '</table></div>';
    }
    $('main').innerHTML = h + '</div>';
  });
}

// ---------- name shows under any user ID box ----------
var LOOK_T = null;
document.addEventListener('input', function (e) {
  var el = e.target;
  if (!el || !el.hasAttribute || !el.hasAttribute('data-id')) return;
  var box = el.nextElementSibling;
  if (!box || !box.classList || !box.classList.contains('idname')) {
    box = document.createElement('div');
    box.className = 'idname';
    el.parentNode.insertBefore(box, el.nextSibling);
  }
  var v = el.value.trim();
  clearTimeout(LOOK_T);
  if (!/^[0-9]{3,12}$/.test(v)) { box.textContent = ''; return; }
  box.style.color = '#8a8aa0'; box.textContent = 'Checking...';
  LOOK_T = setTimeout(function () {
    api('lookup', { shortId: v }).then(function (d) {
      if (el.value.trim() !== v) return;
      if (d.found) { box.style.color = '#0d7a62'; box.textContent = '\u2713 ' + d.name; }
      else { box.style.color = '#c0392b'; box.textContent = 'No user with this ID'; }
    }).catch(function () { box.textContent = ''; });
  }, 400);
});

// ---------- team logins (owner) ----------
var TEAM = [];
var PERM_LIST = [['users', 'Users and ban'], ['agencies', 'Agencies'], ['traders', 'Coin traders'],
  ['tx', 'Transactions'], ['rewards', 'Rewards'], ['store', 'Store'], ['salary', 'Salary'], ['titles', 'Give titles (CEO)']];
function permBoxes(prefix, perms) {
  return '<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 10px;margin-top:6px">' + PERM_LIST.map(function (p) {
    return '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin:0;color:#2b2b3a"><input type="checkbox" id="' + prefix + p[0] + '" style="width:16px;height:16px"' + (perms && perms[p[0]] ? ' checked' : '') + '>' + p[1] + '</label>';
  }).join('') + '</div>';
}
function readPerms(prefix) {
  var o = {};
  PERM_LIST.forEach(function (p) { if ($(prefix + p[0]) && $(prefix + p[0]).checked) o[p[0]] = true; });
  return o;
}
function pTeam() {
  return api('staff_list').then(function (d) {
    TEAM = d.staff || [];
    var h = '<div class="card"><h2>Create sub admin</h2><div class="sub">Sub admin logs in with Gmail and password and sees only what you tick</div><div class="form">' +
      '<label>User ID</label><input id="sa_id" data-id="1" inputmode="numeric" placeholder="Type user ID">' +
      '<label>Name</label><input id="sa_name" placeholder="Rahim">' +
      '<label>Gmail</label><input id="sa_em" type="email" placeholder="rahim@gmail.com">' +
      '<label>Phone</label><input id="sa_ph" inputmode="tel" placeholder="01XXXXXXXXX">' +
      '<label>Password (at least 6 letters)</label><input id="sa_pw" placeholder="Password">' +
      '<label>Permissions</label>' + permBoxes('sa_p_', {}) + '</div>' +
      '<button class="btn" style="width:100%;margin-top:14px" onclick="createSub()">Create sub admin</button></div>';
    var roles = { subadmin: ['Sub Admin', 'p'], agency: ['Agency', ''], reseller: ['Reseller', 'o'] };
    h += '<div class="card"><h2>All team logins<span class="badge" style="background:#eeedfe;color:#4a3fb0">' + TEAM.length + '</span></h2><div class="sub">Agencies and resellers are created in their own pages</div>';
    if (!TEAM.length) h += '<div class="empty">No team logins yet</div>';
    TEAM.forEach(function (t, i) {
      var r = roles[t.role] || [t.role, ''];
      h += '<div style="border:1px solid #ececf3;border-radius:12px;padding:10px;margin-bottom:8px">' +
        '<div style="display:flex;align-items:center;gap:8px"><div class="av" style="width:34px;height:34px;font-size:12px">' + initials(t.name) + '</div>' +
        '<div class="who"><div>' + esc(t.name) + '<span class="tag ' + r[1] + '">' + r[0] + (t.agencyCode ? ' ' + esc(t.agencyCode) : '') + '</span></div>' +
        '<small>' + esc(t.email) + (t.phone ? ' &middot; ' + esc(t.phone) : '') + (t.shortId ? ' &middot; ID ' + esc(t.shortId) : '') + (t.username ? ' &middot; @' + esc(t.username) : '') + '</small></div></div>' +
        (t.role === 'subadmin' ? permBoxes('tp' + i + '_', t.perms) : '') +
        '<div class="acts" style="margin-top:8px;flex-wrap:wrap">' +
        (t.role === 'subadmin' ? '<button class="btn sm" onclick="savePerms(' + i + ')">Save permissions</button>' : '') +
        '<button class="btn l sm" onclick="newPass(' + i + ')">Change password</button>' +
        '<button class="btn r sm" onclick="removeLogin(' + i + ')">Remove login</button></div></div>';
    });
    $('main').innerHTML = h + '</div>';
  });
}
function createSub() {
  var b = { shortId: $('sa_id').value.trim(), name: $('sa_name').value.trim(), email: $('sa_em').value.trim(),
    phone: $('sa_ph').value.trim(), password: $('sa_pw').value, perms: readPerms('sa_p_') };
  if (!b.shortId) { toast('Enter the user ID'); return; }
  if (!b.name) { toast('Enter the name'); return; }
  if (!b.email) { toast('Enter the Gmail'); return; }
  if (b.password.length < 6) { toast('Password must be at least 6 characters'); return; }
  api('create_subadmin', b).then(function () { toast('Sub admin created'); go('team'); }).catch(function (e) { toast(e.message); });
}
function savePerms(i) {
  api('staff_update', { key: TEAM[i].key, perms: readPerms('tp' + i + '_') }).then(function () { toast('Permissions saved'); })
    .catch(function (e) { toast(e.message); });
}
function newPass(i) {
  ask('New password for ' + TEAM[i].email, 'At least 6 characters', function (v) {
    api('staff_update', { key: TEAM[i].key, password: v }).then(function () { toast('Password changed'); })
      .catch(function (e) { toast(e.message); });
  });
}
function removeLogin(i) {
  ask('Remove the login of ' + TEAM[i].email + '?', '', function () {
    api('staff_remove', { key: TEAM[i].key }).then(function () { toast('Login removed'); go('team'); })
      .catch(function (e) { toast(e.message); });
  });
}

// ---------- agency dashboard ----------
function hrs(min) { var h = Math.floor(min / 60), m = min % 60; return h + 'h ' + (m < 10 ? '0' : '') + m + 'm'; }
function pMyAgency() {
  return api('agency_me').then(function (d) {
    var h = '<div class="card"><h2>&#127970; ' + esc(d.name) + '</h2><div class="sub">Code ' + esc(d.agencyCode) + ' &middot; ' + esc(d.month) + '</div><div class="stats">' +
      '<div class="stat" style="background:#f1efff"><div class="ico" style="background:linear-gradient(135deg,#7b6cf6,#5b4fcf)">&#127908;</div><div><b>' + d.hosts.length + '</b><span>Hosts</span></div></div>' +
      '<div class="stat" style="background:#fffbe6"><div class="ico" style="background:linear-gradient(135deg,#facc15,#d4a00a)">&#128142;</div><div><b>' + fmt(d.total) + '</b><span>Gifts this month</span></div></div>' +
      '<div class="stat" style="background:#fff0f3"><div class="ico" style="background:linear-gradient(135deg,#ff7a9c,#e53950)">&#128308;</div><div><b>' + d.hosts.filter(function (x) { return x.live; }).length + '</b><span>Live now</span></div></div>' +
      '<div class="stat" style="background:#f7efff"><div class="ico" style="background:linear-gradient(135deg,#c084fc,#9333ea)">&#128221;</div><div><b>' + d.requests.length + '</b><span>Host requests</span></div></div>' +
      '</div></div>';
    AG_REQ = d.requests;
    h += '<div class="card"><h2>Approve host by ID</h2><div class="sub">The host sends a request from the app with your agency code ' + esc(d.agencyCode) + '</div>' +
      '<div class="form"><input id="ap_id" data-id="1" inputmode="numeric" placeholder="User ID"></div>' +
      '<button class="btn g" style="width:100%;margin-top:10px" onclick="approveById()">Approve</button></div>';
    if (d.requests.length) {
      h += '<div class="card"><h2>Host requests</h2><div style="height:8px"></div>';
      d.requests.forEach(function (r) {
        h += '<div class="rank"><div class="av" style="width:32px;height:32px;font-size:12px">' + initials(r.name) + '</div><div class="who"><div>' + esc(r.name) + '</div><small>ID ' + esc(r.shortId) + ' &middot; ' + esc(r.type) + '</small></div>' +
          '<div class="acts"><button class="btn g sm" onclick="decide(&quot;' + esc(r.uid) + '&quot;,true)">Accept</button><button class="btn r sm" onclick="decide(&quot;' + esc(r.uid) + '&quot;,false)">Reject</button></div></div>';
      });
      h += '</div>';
    }
    h += '<div class="card"><h2>My hosts</h2><div class="sub">Gift target, live days and live hours this month</div>';
    if (!d.hosts.length) h += '<div class="empty">No hosts yet</div>';
    d.hosts.forEach(function (x) {
      var pct = x.target ? Math.min(100, Math.round(x.gifts * 100 / x.target)) : 0;
      var col = pct >= 100 ? '#1d9e75' : '#f0a020';
      h += '<div class="rank" style="align-items:flex-start"><div class="av">' + initials(x.name) + '</div><div class="who" style="white-space:normal">' +
        '<div>' + esc(x.name) + ' <small>ID ' + esc(x.shortId) + '</small>' + (x.live ? '<span class="tag r">LIVE</span>' : '') + '</div>' +
        '<div style="height:7px;border-radius:4px;background:#ececf3;margin:6px 0;overflow:hidden"><div style="height:100%;width:' + pct + '%;background:' + col + '"></div></div>' +
        '<small>&#128142; ' + fmt(x.gifts) + (x.target ? ' / ' + fmt(x.target) : '') + ' &middot; ' + x.days + ' days &middot; ' + hrs(x.minutes) + (x.salary ? ' &middot; Salary &#129689; ' + fmt(x.salary) : '') + '</small></div></div>';
    });
    $('main').innerHTML = h + '</div>';
  });
}
var AG_REQ = [];
function approveById() {
  var id = $('ap_id').value.trim();
  if (!id) { toast('Enter the user ID'); return; }
  var r = AG_REQ.filter(function (x) { return String(x.shortId) === id; })[0];
  if (!r) { toast('No host request from this ID'); return; }
  decide(r.uid, true);
}
function decide(uid, accept) {
  api('agency_decide', { hostUid: uid, accept: accept }).then(function () { toast(accept ? 'Host accepted' : 'Request rejected'); go('myagency'); })
    .catch(function (e) { toast(e.message); });
}

// ---------- reseller dashboard ----------
function pMyCoins() {
  return api('reseller_me').then(function (d) {
    var h = '<div class="card"><div style="display:flex;align-items:center;gap:10px"><div class="av">' + initials(d.me.name) + '</div>' +
      '<div class="who"><div>' + esc(d.me.name) + '</div><small>Reseller &middot; ID ' + esc(d.me.shortId) + '</small></div>' +
      '<div style="text-align:right"><div style="font-size:22px;font-weight:700;color:#d18a00">' + fmt(d.me.coins) + '</div><small style="color:#8a8aa0">My coins</small></div></div></div>';
    if (!d.isReseller) h += '<div class="card empty">Your reseller access is off. Contact the owner.</div>';
    h += '<div class="card"><h2>Send coins</h2><div class="form">' +
      '<label>User ID</label><input id="rs_id" data-id="1" inputmode="numeric" placeholder="Type user ID">' +
      '<label>Coins</label><input id="rs_amt" inputmode="numeric" placeholder="Type coins"></div>' +
      '<button class="btn g" style="width:100%;margin-top:12px" onclick="resSend()">Send</button></div>';
    h += '<div class="card"><h2>History</h2><div style="height:6px"></div>';
    if (!d.tx.length) h += '<div class="empty">No history yet</div>';
    d.tx.forEach(function (t) {
      h += '<div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid #f2f2f6;font-size:13px">' +
        '<div>' + (t.out ? 'To ' : 'From ') + esc(t.other || '') + ' &middot; ' + esc(t.otherName) + '<br><small style="color:#8a8aa0">' + esc(when(t.ts)) + '</small></div>' +
        '<b style="color:' + (t.out || t.type === 'admin_remove' ? '#d64545' : '#1d9e75') + '">' + (t.out || t.type === 'admin_remove' ? '-' : '+') + fmt(t.amount) + '</b></div>';
    });
    $('main').innerHTML = h + '</div>';
  });
}
function resSend() {
  var id = $('rs_id').value.trim(), amt = parseInt($('rs_amt').value, 10);
  if (!id) { toast('Enter the user ID'); return; }
  if (!(amt > 0)) { toast('Enter the coins'); return; }
  ask('Send ' + fmt(amt) + ' coins to ID ' + id + '?', '', function () {
    api('reseller_send', { shortId: id, amount: amt }).then(function () { toast('Coins sent'); go('mycoins'); })
      .catch(function (e) { toast(e.message); });
  });
}

if (AUTH) {
  startSession(false);
} else {
  showLogin();
}
</script>
</body>
</html>`;