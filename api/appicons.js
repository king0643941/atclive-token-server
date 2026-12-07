// Public list for the app: custom icons (App Icons page), banners, and the theme in use (Themes page).
// { icons: { nav_home: "https://..." }, banners: [{ image, link } or { top, link }], theme: { id, name, bg, dim } }
// After the dashboard banners come the automatic ones: top host, sender, room, agency and gamer of the week.
// Icons of the theme in use replace the App Icons ones.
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

function goodLinks(raw) {
  const out = {};
  Object.keys(raw || {}).forEach((k) => {
    if (typeof raw[k] === 'string' && raw[k].indexOf('https://') === 0) out[k] = raw[k];
  });
  return out;
}

// ---------- automatic "top of the week" banners (from the ranking numbers) ----------
// weeksBack 0 = this week, 1 = last week (Monday to Sunday, Bangladesh time)
function weekKeys(weeksBack) {
  const t = new Date(Date.now() + 6 * 3600 * 1000);
  const back = (t.getUTCDay() + 6) % 7 + 7 * weeksBack; // days since that Monday
  const mon = new Date(t.getTime() - back * 86400000).toISOString().slice(0, 10);
  return { rank: 'w' + mon, game: mon };
}

function short(n) {
  const f = (v) => { let s = v.toFixed(v >= 100 ? 1 : 2); while (s.indexOf('.') >= 0 && /[0.]$/.test(s)) s = s.slice(0, -1); return s; };
  if (n >= 1000000) return f(n / 1000000) + 'M';
  if (n >= 1000) return f(n / 1000) + 'K';
  return String(n);
}

async function topOf(path) {
  const v = (await db.ref(path).orderByValue().limitToLast(1).once('value')).val() || {};
  const id = Object.keys(v)[0];
  return id && typeof v[id] === 'number' && v[id] > 0 ? { id, score: v[id] } : null;
}

const ROLE_ITEMS = {
  ready_ceo: 'CEO', ready_super_admin: 'Super Admin', ready_admin: 'Admin', ready_agency: 'Agency',
  ready_reseller: 'Reseller', ready_host: 'Host', ready_gamer: 'Gamer',
};
const BADGE_ORDER = ['CEO', 'Super Admin', 'Admin', 'Agency', 'Reseller', 'Host', 'Gamer'];

async function user(uid) {
  const [us, ag, rs, hs, own] = await Promise.all([
    db.ref('users/' + uid).once('value'), db.ref('agencyOf/' + uid).once('value'),
    db.ref('resellers/' + uid).once('value'), db.ref('hosts/' + uid).once('value'),
    db.ref('user_items/' + uid).once('value'),
  ]);
  const u = us.val() || {};
  // the same badges as on the profile (VIP is added by the app): role items from the Store + agency, reseller, host
  const set = new Set();
  const items = own.val() || {};
  const now = Date.now();
  Object.keys(ROLE_ITEMS).forEach((id) => { if (items[id] && items[id].expires > now) set.add(ROLE_ITEMS[id]); });
  if (ag.val()) set.add('Agency');
  if (rs.val() === true) set.add('Reseller');
  if (hs.exists()) set.add('Host');
  const badges = BADGE_ORDER.filter((b) => set.has(b));
  return { name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 24) : 'ATCLIVE User', shortId: u.shortId ? String(u.shortId) : '', badges };
}

// the winners of LAST week stay on the banner for the whole of this week (7 days);
// on Monday the new winners come. In the first week (no last week yet) this week's leaders show.
async function winner(path, last, now) {
  return (await topOf(path + last)) || (await topOf(path + now));
}

async function topBanners() {
  const last = weekKeys(1);
  const now = weekKeys(0);
  const [host, rich, agency, gamer, room] = await Promise.all([
    winner('rank/charm/', last.rank, now.rank), winner('rank/wealth/', last.rank, now.rank),
    winner('rank/agency/', last.rank, now.rank), winner('game_top/', last.game, now.game),
    winner('rank/room/', last.rank, now.rank),
  ]);
  const out = [];
  if (host) {
    const u = await user(host.id);
    out.push({ kind: 'host', title: 'TOP HOST OF THE WEEK', uid: host.id, name: u.name, sub: 'ID ' + u.shortId, badges: u.badges });
  }
  if (rich) {
    const u = await user(rich.id);
    out.push({ kind: 'sender', title: 'TOP SENDER OF THE WEEK', uid: rich.id, name: u.name, sub: 'ID ' + u.shortId, badges: u.badges });
  }
  if (room) {
    const u = await user(room.id);
    out.push({ kind: 'room', title: 'TOP ROOM OF THE WEEK', uid: room.id, name: u.name + '\'s room', sub: 'ID ' + u.shortId, badges: u.badges });
  }
  if (agency) {
    const a = (await db.ref('agencies/' + agency.id).once('value')).val() || {};
    out.push({ kind: 'agency', title: 'TOP AGENCY OF THE WEEK', uid: a.owner || '', name: (a.name || 'Agency ' + agency.id).slice(0, 24), sub: 'Agency ID ' + agency.id });
  }
  if (gamer) {
    const u = await user(gamer.id);
    out.push({ kind: 'gamer', title: 'TOP GAMER OF THE WEEK', uid: gamer.id, name: u.name, sub: 'ID ' + u.shortId, badges: u.badges });
  }
  return out.map((t) => ({ top: t, link: 'ranking' }));
}

module.exports = async (req, res) => {
  try {
    const [rawIcons, list, activeId] = await Promise.all([
      db.ref('app_icons').once('value'),
      db.ref('app_banners').once('value'),
      db.ref('app_theme_active').once('value'),
    ]);
    const icons = goodLinks(rawIcons.val());
    let theme = null;
    const id = activeId.val();
    if (typeof id === 'string' && id) {
      const t = (await db.ref('app_themes/' + id).once('value')).val();
      if (t) {
        Object.assign(icons, goodLinks(t.icons));
        theme = {
          id,
          name: typeof t.name === 'string' ? t.name : '',
          bg: typeof t.bg === 'string' && t.bg.indexOf('https://') === 0 ? t.bg : '',
          dim: Math.max(0, Math.min(80, parseInt(t.dim, 10) || 0)),
        };
      }
    }
    const raw = list.val() || [];
    const banners = (Array.isArray(raw) ? raw : Object.values(raw))
      .filter((b) => b && typeof b.image === 'string' && b.image.indexOf('https://') === 0)
      .slice(0, 8)
      .map((b) => ({ image: b.image, link: typeof b.link === 'string' ? b.link : '' }));
    try {
      banners.push(...(await topBanners()));
    } catch (e) {
      console.error('top banners failed', e);
    }
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.status(200).json({ icons, banners, theme });
  } catch (e) {
    return res.status(500).json({ error: 'server error' });
  }
};
