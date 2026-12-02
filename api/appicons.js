// Public list of custom app icons set from the dashboard (App Icons page).
// The app reads it on start: { icons: { nav_home: "https://..." }, banners: [{ image, link }] }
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

module.exports = async (req, res) => {
  try {
    const raw = (await db.ref('app_icons').once('value')).val() || {};
    const icons = {};
    Object.keys(raw).forEach((k) => {
      if (typeof raw[k] === 'string' && raw[k].indexOf('https://') === 0) icons[k] = raw[k];
    });
    const list = (await db.ref('app_banners').once('value')).val() || [];
    const banners = (Array.isArray(list) ? list : Object.values(list))
      .filter((b) => b && typeof b.image === 'string' && b.image.indexOf('https://') === 0)
      .slice(0, 8)
      .map((b) => ({ image: b.image, link: typeof b.link === 'string' ? b.link : '' }));
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.status(200).json({ icons, banners });
  } catch (e) {
    return res.status(500).json({ error: 'server error' });
  }
};
