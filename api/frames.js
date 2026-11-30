const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
    databaseURL:
      process.env.FIREBASE_DB_URL ||
      'https://atclive-a97a3-default-rtdb.asia-southeast1.firebasedatabase.app',
  });
}
const db = admin.database();

// Ready-made frame pictures (PNG with a clear centre) and a one-time setup page
// that adds them to the store. Picture link: /api/frames?f=<name>
const IMAGES = Object.assign({},
  require('./_img1'),
  require('./_img2'),
  require('./_img3'),
  require('./_img4'),
  require('./_img5'),
  require('./_img6'),
  require('./_img7'),
  require('./_img8'),
  require('./_img9'),
  require('./_img10')
);

const ITEMS = [
  { "key": "entry_dragon", "type": "entry", "name": "Dragon", "price": 500000 },
  { "key": "entry_phoenix", "type": "entry", "name": "Phoenix", "price": 400000 },
  { "key": "entry_lion", "type": "entry", "name": "Lion King", "price": 350000 },
  { "key": "entry_royal_horse", "type": "entry", "name": "Royal Horse", "price": 300000 },
  { "key": "entry_golden_eagle", "type": "entry", "name": "Golden Eagle", "price": 250000 },
  { "key": "entry_sports_car", "type": "entry", "name": "Sports Car", "price": 200000 },
  {
    "key": "royal_gold",
    "type": "frame",
    "name": "Royal Gold",
    "price": 200000
  },
  {
    "key": "diamond_ice",
    "type": "frame",
    "name": "Diamond Ice",
    "price": 150000
  },
  {
    "key": "rose_love",
    "type": "frame",
    "name": "Rose Love",
    "price": 60000
  },
  {
    "key": "phoenix_flame",
    "type": "frame",
    "name": "Phoenix Flame",
    "price": 300000
  },
  {
    "key": "emerald_crown",
    "type": "frame",
    "name": "Emerald Crown",
    "price": 180000
  },
  {
    "key": "ocean_sapphire",
    "type": "frame",
    "name": "Ocean Sapphire",
    "price": 90000
  },
  {
    "key": "galaxy_neon",
    "type": "frame",
    "name": "Galaxy Neon",
    "price": 120000
  },
  {
    "key": "angel_halo",
    "type": "frame",
    "name": "Angel Halo",
    "price": 250000
  },
  {
    "key": "black_gold",
    "type": "frame",
    "name": "Black Gold",
    "price": 400000
  },
  {
    "key": "rainbow_prism",
    "type": "frame",
    "name": "Rainbow Prism",
    "price": 80000
  },
  {
    "key": "ruby_heart",
    "type": "frame",
    "name": "Ruby Heart",
    "price": 70000
  },
  {
    "key": "golden_wings",
    "type": "frame",
    "name": "Golden Wings",
    "price": 350000
  },
  {
    "key": "agency",
    "type": "frame",
    "name": "Agency",
    "price": 0
  },
  {
    "key": "admin",
    "type": "frame",
    "name": "Admin",
    "price": 0
  },
  {
    "key": "super_admin",
    "type": "frame",
    "name": "Super Admin",
    "price": 0
  },
  {
    "key": "ceo",
    "type": "frame",
    "name": "CEO",
    "price": 0
  },
  {
    "key": "reseller",
    "type": "frame",
    "name": "Reseller",
    "price": 0
  },
  {
    "key": "host",
    "type": "frame",
    "name": "Host",
    "price": 0
  },
  {
    "key": "gamer",
    "type": "frame",
    "name": "Gamer",
    "price": 0
  },
  {
    "key": "vip_1",
    "type": "vip",
    "name": "VIP 1",
    "price": 100000
  },
  {
    "key": "vip_2",
    "type": "vip",
    "name": "VIP 2",
    "price": 300000
  },
  {
    "key": "vip_3",
    "type": "vip",
    "name": "VIP 3",
    "price": 800000
  },
  {
    "key": "entry_king_crown",
    "type": "entry",
    "name": "King Crown",
    "price": 250000
  },
  {
    "key": "entry_diamond_star",
    "type": "entry",
    "name": "Diamond Star",
    "price": 150000
  },
  {
    "key": "entry_rose_love",
    "type": "entry",
    "name": "Rose Love",
    "price": 60000
  },
  {
    "key": "entry_thunder",
    "type": "entry",
    "name": "Thunder",
    "price": 120000
  },
  {
    "key": "entry_golden_sun",
    "type": "entry",
    "name": "Golden Sun",
    "price": 100000
  },
  {
    "key": "entry_ice_storm",
    "type": "entry",
    "name": "Ice Storm",
    "price": 90000
  },
  {
    "key": "entry_royal_knight",
    "type": "entry",
    "name": "Royal Knight",
    "price": 300000
  },
  {
    "key": "entry_magic_spark",
    "type": "entry",
    "name": "Magic Spark",
    "price": 80000
  }
];

const BASE = 'https://atclive-token-server.vercel.app/api/frames?f=';

function isAdmin(key) {
  const k = process.env.ADMIN_KEY;
  return !!k && typeof key === 'string' && key === k;
}

const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>ATCLIVE Frames</title>
<style>body{font-family:-apple-system,Roboto,Arial,sans-serif;background:#f4f5fb;margin:0;padding:18px;color:#2b2b3a}
.card{background:#fff;border-radius:16px;padding:18px;max-width:520px;margin:0 auto 14px}
h1{font-size:20px;margin:0 0 6px}p{color:#6b6b80;font-size:14px}
input{width:100%;box-sizing:border-box;border:1px solid #dcdce8;border-radius:10px;padding:11px;font:inherit;margin:8px 0}
button{width:100%;background:#5b4fcf;color:#fff;border:none;border-radius:10px;padding:12px;font:inherit;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;align-items:center}.grid img{width:100%;background:#1b1030;border-radius:12px}
#msg{margin-top:10px;font-size:14px}</style></head><body>
<div class="card"><h1>Add ready frames to the store</h1>
<p>Adds 19 frames (12 for the shop, 7 role frames), 14 entries (6 big ones: Dragon, Phoenix, Lion King, Royal Horse, Golden Eagle, Sports Car) and 3 VIP badges. Role frames (Agency, Admin, Super Admin, CEO, Reseller, Host, Gamer) stay hidden from the shop: give them for free in Store. Running this again only adds the new ones. Prices you changed in Store stay as they are.</p>
<input id="pw" type="password" placeholder="Owner password"><button onclick="go()">Add to store</button><div id="msg"></div></div>
<div class="card"><div class="grid">${Object.keys(IMAGES).map((n) => '<img src="/api/frames?f=' + n + '">').join('')}</div></div>
<script>
function go(){var pw=document.getElementById('pw').value;var m=document.getElementById('msg');
if(!pw){m.textContent='Enter the password';return;}m.textContent='Adding...';
fetch('/api/frames',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({adminKey:pw})})
.then(function(r){return r.json().then(function(j){m.textContent=r.ok?('Done. '+j.added+' new, '+j.count+' items are in the store.'):(j.error||'Error');});})
.catch(function(){m.textContent='Network error';});}
</script></body></html>`;

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const f = String((req.query && req.query.f) || '');
    if (f) {
      if (!IMAGES[f]) return res.status(404).send('Not found');
      res.setHeader('Content-Type', IMAGES[f].startsWith('UklGR') ? 'image/webp' : 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.status(200).send(Buffer.from(IMAGES[f], 'base64'));
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(PAGE);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' });
  const body = req.body || {};
  if (!isAdmin(body.adminKey)) return res.status(403).json({ error: 'Wrong password' });
  try {
    const have = (await db.ref('store_items').once('value')).val() || {};
    const updates = {};
    let added = 0;
    ITEMS.forEach((it) => {
      const id = 'ready_' + it.key;
      if (have[id]) {
        updates[id + '/image'] = BASE + it.key;
        return;
      }
      added++;
      updates[id] = {
        type: it.type, name: it.name, price: it.price, days: 30,
        image: BASE + it.key, active: it.price > 0, ts: Date.now(),
      };
    });
    await db.ref('store_items').update(updates);
    return res.status(200).json({ ok: true, count: ITEMS.length, added });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
};
