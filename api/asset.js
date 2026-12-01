// Files uploaded from the admin Store page (pictures and SVGA animations).
// Link: /api/asset?k=<key>.<ext>
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)),
    databaseURL:
      process.env.FIREBASE_DB_URL ||
      'https://atclive-a97a3-default-rtdb.asia-southeast1.firebasedatabase.app',
  });
}

const TYPES = {
  svga: 'application/octet-stream', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', gif: 'image/gif',
};

module.exports = async (req, res) => {
  const k = String((req.query && req.query.k) || '');
  const m = k.match(/^([A-Za-z0-9_-]{6,40})\.(svga|png|webp|jpg|gif)$/);
  if (!m) return res.status(404).send('Not found');
  try {
    const snap = await admin.database().ref('assets/' + m[1] + '_' + m[2]).once('value');
    const v = snap.val();
    if (!v || typeof v.data !== 'string') return res.status(404).send('Not found');
    res.setHeader('Content-Type', TYPES[m[2]]);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.status(200).send(Buffer.from(v.data, 'base64'));
  } catch (err) {
    return res.status(500).send('Server error');
  }
};
