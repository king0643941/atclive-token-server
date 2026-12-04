// Public: the newest app version set from the dashboard (App Update page).
// The app reads it on start: { versionCode, versionName, url, notes, force }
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
    const u = (await db.ref('app_update').once('value')).val() || {};
    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.status(200).json({
      versionCode: typeof u.versionCode === 'number' ? u.versionCode : 0,
      versionName: typeof u.versionName === 'string' ? u.versionName : '',
      url: typeof u.url === 'string' ? u.url : '',
      notes: typeof u.notes === 'string' ? u.notes : '',
      force: !!u.force,
    });
  } catch (e) {
    return res.status(500).json({ error: 'server error' });
  }
};
