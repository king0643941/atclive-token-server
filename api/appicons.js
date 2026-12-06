// Public list for the app: custom icons (App Icons page), banners, and the theme in use (Themes page).
// { icons: { nav_home: "https://..." }, banners: [{ image, link }], theme: { id, name, bg, dim } }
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
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.status(200).json({ icons, banners, theme });
  } catch (e) {
    return res.status(500).json({ error: 'server error' });
  }
};
