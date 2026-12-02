// Public list of custom app icons set from the dashboard (App Icons page).
// The app reads it on start: { icons: { nav_home: "https://...", ... } }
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
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.status(200).json({ icons });
  } catch (e) {
    return res.status(500).json({ error: 'server error' });
  }
};
