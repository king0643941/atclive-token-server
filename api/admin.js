const admin = require('firebase-admin');
const crypto = require('crypto');

let initError = null;
try {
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
} catch (e) {
  initError = e;
}
const db = initError ? null : admin.database();

function T(p, ms) {
  return Promise.race([
    p,
    new Promise((_, rej) =>
      setTimeout(() => rej(new Error('Firebase is not responding (timeout)')), ms || 8000)
    ),
  ]);
}

function keyOk(key) {
  const expected = process.env.ADMIN_KEY;
  if (!expected || typeof key !== 'string') return false;
  const a = crypto.createHash('sha256').update(key).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ATCLIVE Admin</title>
<style>
body{font-family:sans-serif;max-width:480px;margin:20px auto;padding:0 14px}
input,button{width:100%;padding:12px;margin:6px 0;font-size:16px;box-sizing:border-box}
button{background:#168a40;color:#fff;border:0;border-radius:6px}
button.b{background:#444}
button.p{background:#7b2ff7}
button.r{background:#c62828}
h3{margin:22px 0 4px;border-top:1px solid #ccc;padding-top:14px}
pre{background:#eee;padding:10px;white-space:pre-wrap}
</style></head><body>
<h2>ATCLIVE Admin</h2>
<input id="key" type="password" placeholder="Owner password (ADMIN_KEY)">
<input id="sid" inputmode="numeric" placeholder="User ID (e.g. 10001)">

<h3>Coins and resellers</h3>
<input id="amt" inputmode="numeric" placeholder="Number of coins">
<button onclick="go('add')">Add coins</button>
<button class="b" onclick="go('lookup')">View balance</button>
<button class="b" onclick="go('reseller_on')">Make reseller</button>
<button class="b" onclick="go('reseller_off')">Cancel reseller</button>

<h3>Agency</h3>
<input id="aname" placeholder="Agency name (e.g. Star Agency)">
<button class="p" onclick="go('agency_make')">Make agency (user ID above)</button>
<button class="b" onclick="go('agency_list')">List all agencies</button>
<input id="acode" inputmode="numeric" placeholder="Agency ID (e.g. 20001)">
<button class="r" onclick="go('agency_remove')">Remove agency</button>

<h3>Host (direct, without agency)</h3>
<button class="p" onclick="go('host_on')">Make host (user ID above)</button>
<button class="r" onclick="go('host_off')">Remove host</button>

<pre id="out"></pre>
<script>
async function go(action){
  const out=document.getElementById('out');
  out.textContent='Please wait...';
  const ctl=new AbortController();
  const t=setTimeout(function(){ctl.abort();},20000);
  try{
    const r=await fetch('/api/admin',{method:'POST',signal:ctl.signal,
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:action,key:key.value,shortId:sid.value.trim(),
        amount:amt.value.trim(),agencyName:aname.value.trim(),agencyCode:acode.value.trim()})});
    const txt=await r.text();
    out.textContent='HTTP '+r.status+' '+txt;
  }catch(e){
    out.textContent=(e.name==='AbortError')?'No answer in 20 seconds':'Error: '+e;
  }finally{clearTimeout(t);}
}
</script></body></html>`;

// ---------- agency + hosting (same data as api/coins.js) ----------
// agencies/<code> = { owner, name, ts }   agencyOf/<uid> = code
// hosts/<uid> = { agency: code | 'owner', ts }   agency_hosts/<code>/<uid> = true
// host_requests/<code>/<uid>   host_pending/<uid> = code

async function removeHost(uid) {
  const h = (await T(db.ref('hosts/' + uid).once('value'))).val();
  if (h && h.agency && h.agency !== 'owner') {
    await T(db.ref('agency_hosts/' + h.agency + '/' + uid).remove());
  }
  await T(db.ref('hosts/' + uid).remove());
}

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(PAGE);
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method not allowed' });
  }
  const body = req.body || {};
  if (!keyOk(body.key)) {
    return res.status(401).json({ error: 'wrong password' });
  }
  if (initError) {
    console.error(initError);
    return res
      .status(500)
      .json({ error: 'Firebase did not start', detail: String(initError.message) });
  }

  try {
    // ----- actions that don't need a user ID -----
    if (body.action === 'agency_list') {
      const all = (await T(db.ref('agencies').once('value'))).val() || {};
      const list = [];
      for (const code of Object.keys(all)) {
        const hosts = (await T(db.ref('agency_hosts/' + code).once('value'))).numChildren();
        const ownerId =
          (await T(db.ref('wallets/' + all[code].owner + '/shortId').once('value'))).val() || '';
        list.push({ agencyId: code, name: all[code].name, ownerId, hosts });
      }
      return res.status(200).json({ ok: true, count: list.length, agencies: list });
    }

    if (body.action === 'agency_remove') {
      const code = String(body.agencyCode || '').trim();
      if (!/^\d{3,12}$/.test(code)) {
        return res.status(400).json({ error: 'bad agency id' });
      }
      const agency = (await T(db.ref('agencies/' + code).once('value'))).val();
      if (!agency) return res.status(404).json({ error: 'agency not found' });
      const hosts = (await T(db.ref('agency_hosts/' + code).once('value'))).val() || {};
      for (const h of Object.keys(hosts)) {
        await T(db.ref('hosts/' + h).remove());
      }
      const reqs = (await T(db.ref('host_requests/' + code).once('value'))).val() || {};
      for (const r of Object.keys(reqs)) {
        await T(db.ref('host_pending/' + r).remove());
      }
      await T(db.ref('agency_hosts/' + code).remove());
      await T(db.ref('host_requests/' + code).remove());
      await T(db.ref('agencyOf/' + agency.owner).remove());
      await T(db.ref('agencies/' + code).remove());
      return res.status(200).json({ ok: true, removed: code, hostsRemoved: Object.keys(hosts).length });
    }

    // ----- actions for one user (by short ID) -----
    const shortId = String(body.shortId || '').trim();
    if (!/^\d{3,12}$/.test(shortId)) {
      return res.status(400).json({ error: 'bad user id' });
    }
    const uid = (await T(db.ref('shortIds/' + shortId).once('value'))).val();
    if (!uid) return res.status(404).json({ error: 'user not found' });

    if (body.action === 'lookup') {
      const w = (await T(db.ref('wallets/' + uid).once('value'))).val() || {};
      const reseller =
        (await T(db.ref('resellers/' + uid).once('value'))).val() === true;
      const host = (await T(db.ref('hosts/' + uid).once('value'))).val();
      const agencyId = (await T(db.ref('agencyOf/' + uid).once('value'))).val() || '';
      return res.status(200).json({
        ok: true,
        shortId,
        coins: w.coins || 0,
        earned: w.earned || 0,
        reseller,
        host: host ? String(host.agency) : 'no',
        agencyId,
      });
    }

    if (body.action === 'add') {
      const amount = parseInt(body.amount, 10);
      if (!(amount >= 1 && amount <= 10000000)) {
        return res.status(400).json({ error: 'bad amount' });
      }
      await T(
        db
          .ref('wallets/' + uid + '/coins')
          .transaction((cur) => (typeof cur === 'number' ? cur : 0) + amount)
      );
      await T(
        db.ref('txlog').push({
          type: 'mint',
          to: uid,
          amount,
          ts: admin.database.ServerValue.TIMESTAMP,
        })
      );
      const coins = (await T(db.ref('wallets/' + uid + '/coins').once('value'))).val();
      return res.status(200).json({ ok: true, shortId, coins });
    }

    if (body.action === 'reseller_on') {
      await T(db.ref('resellers/' + uid).set(true));
      return res.status(200).json({ ok: true, shortId, reseller: true });
    }
    if (body.action === 'reseller_off') {
      await T(db.ref('resellers/' + uid).remove());
      return res.status(200).json({ ok: true, shortId, reseller: false });
    }

    if (body.action === 'agency_make') {
      const existing = (await T(db.ref('agencyOf/' + uid).once('value'))).val();
      if (existing) {
        return res.status(200).json({ ok: true, shortId, agencyId: String(existing), already: true });
      }
      const counter = await T(
        db.ref('counters/agency').transaction((c) => (c || 20000) + 1)
      );
      const code = String(counter.snapshot.val());
      let name = String(body.agencyName || '').trim().slice(0, 30);
      if (!name) {
        const userName = (await T(db.ref('users/' + uid + '/name').once('value'))).val();
        name = (typeof userName === 'string' && userName.trim() ? userName.trim() : 'ATCLIVE')
          + ' Agency';
      }
      await T(
        db.ref('agencies/' + code).set({
          owner: uid,
          name,
          ts: admin.database.ServerValue.TIMESTAMP,
        })
      );
      await T(db.ref('agencyOf/' + uid).set(code));
      return res.status(200).json({ ok: true, shortId, agencyId: code, name });
    }

    if (body.action === 'host_on') {
      await removeHost(uid);
      await T(
        db.ref('hosts/' + uid).set({
          agency: 'owner',
          ts: admin.database.ServerValue.TIMESTAMP,
        })
      );
      const pending = (await T(db.ref('host_pending/' + uid).once('value'))).val();
      if (pending) {
        await T(db.ref('host_requests/' + pending + '/' + uid).remove());
        await T(db.ref('host_pending/' + uid).remove());
      }
      return res.status(200).json({ ok: true, shortId, host: true });
    }

    if (body.action === 'host_off') {
      await removeHost(uid);
      return res.status(200).json({ ok: true, shortId, host: false });
    }

    return res.status(400).json({ error: 'unknown action' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'server error', detail: String(e.message) });
  }
};
