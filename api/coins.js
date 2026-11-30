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

    if (body.action === 'register') {
      const wallet = await ensureWallet(uid);
      const reseller = (await db.ref('resellers/' + uid).once('value')).val() === true;
      const hosting = await hostingStatus(uid);
      return res.status(200).json({ ok: true, ...wallet, reseller, ...hosting });
    }

    if (body.action === 'gift') {
      const gift = GIFTS[parseInt(body.giftIndex, 10)];
      const hostId = typeof body.hostId === 'string' ? body.hostId : '';
      if (!gift) return res.status(400).json({ error: 'bad gift' });
      if (!hostId || hostId === uid) {
        return res.status(400).json({ error: 'bad host' });
      }
      const live = await db.ref('live_hosts/' + hostId).once('value');
      if (!live.exists()) {
        return res.status(400).json({ error: 'host not live' });
      }
      if (!(await takeCoins(uid, gift.price))) {
        return res.status(402).json({ error: 'not enough coins' });
      }
      await db
        .ref('wallets/' + hostId + '/earned')
        .transaction((cur) => (typeof cur === 'number' ? cur : 0) + gift.price);
      await db.ref('live_gifts/' + hostId).push({
        name: cleanName(body.name),
        gift: gift.label,
        ts: admin.database.ServerValue.TIMESTAMP,
      });
      const coins = (await db.ref('wallets/' + uid + '/coins').once('value')).val() || 0;
      return res.status(200).json({ ok: true, coins });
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
          db.ref('host_score/' + h).once('value'),
          db.ref('live_hosts/' + h).once('value'),
          db.ref('wallets/' + h + '/shortId').once('value'),
          userName(h),
          db.ref('hosts/' + h).once('value'),
        ]);
        const s = score.val() || {};
        const hv = hostSnap.val() || {};
        return {
          uid: h,
          name,
          shortId: shortSnap.val() || '',
          live: liveSnap.exists(),
          type: hv.type || 'both',
          monthIncome: s.month === month && typeof s.monthScore === 'number' ? s.monthScore : 0,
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
