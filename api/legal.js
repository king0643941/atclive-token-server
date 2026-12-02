// ATCLIVE public pages: /api/legal?p=privacy  and  /api/legal?p=terms
const EMAIL = 'king0643941@gmail.com';
const UPDATED = '2 December 2026';

const PRIVACY = `
<h1>Privacy Policy</h1>
<p class="d">Last updated: ${UPDATED}</p>
<p>ATCLIVE is an entertainment app for live video, audio rooms, chat and fun with friends. It is a personal hobby project, made to learn and to see if we can build an app like this, and not as a business or company. It is a place for a circle of friends to hang out, chat and pass the time. It is operated from Bangladesh. This page explains what information we collect and how we use it.</p>

<h2>1. Information we collect</h2>
<ul>
<li><b>Account details:</b> your name, email and profile photo when you sign in with Google.</li>
<li><b>Profile details:</b> the name, photo and other details you add to your profile.</li>
<li><b>App activity:</b> your ATCLIVE ID, live and audio room activity, chat messages and gifts sent in the app.</li>
<li><b>Device details:</b> a device ID used to keep accounts safe and stop abuse.</li>
<li><b>Camera and microphone:</b> used only while you are live or on a seat, so others can see and hear you. We do not record your lives.</li>
</ul>

<h2>2. How we use it</h2>
<ul>
<li>To run the app: sign-in, profiles, lives, audio rooms, chat and gifts.</li>
<li>To keep the app safe: stop fake accounts, spam and people who break the rules.</li>
<li>To improve the app and fix problems.</li>
</ul>

<h2>3. Who we share it with</h2>
<p>We do not sell your information. We use trusted services to run the app:</p>
<ul>
<li><b>Google Firebase</b> for sign-in and data storage.</li>
<li><b>Agora</b> for live video and audio.</li>
<li><b>Vercel</b> for our app server.</li>
<li><b>YouTube</b> when you watch videos together in an audio room.</li>
</ul>
<p>We may share information if the law requires it.</p>

<h2>4. Public information</h2>
<p>Your name, photo, ATCLIVE ID, lives and messages in rooms can be seen by other users.</p>

<h2>5. Keeping your data safe</h2>
<p>Your data is kept on secure servers. No system is 100% safe, but we work hard to protect it.</p>

<h2>6. Deleting your account</h2>
<p>To delete your account and data, email us from the email you sign in with, and include your ATCLIVE ID.</p>

<h2>7. Age</h2>
<p>ATCLIVE is for people aged 18 and over. We do not knowingly allow anyone under 18 to use the app.</p>

<h2>8. Changes</h2>
<p>We may update this policy. The new date will be shown at the top of this page.</p>

<h2>9. Contact</h2>
<p>Email: <a href="mailto:${EMAIL}">${EMAIL}</a></p>
`;

const TERMS = `
<h1>Terms of Use</h1>
<p class="d">Last updated: ${UPDATED}</p>
<p>Welcome to ATCLIVE. By using the app you agree to these terms.</p>

<h2>1. About ATCLIVE</h2>
<p>ATCLIVE is an entertainment app for live video, audio rooms, chat and fun. It is a personal hobby project, made to learn and to see if we can build an app like this, and not as a business or company. It is a place for a circle of friends to hang out, chat and pass the time. It is not a gaming or gambling app. It is operated from Bangladesh.</p>

<h2>2. Who can use it</h2>
<p>You must be 18 years or older to use ATCLIVE.</p>

<h2>3. Your account</h2>
<ul>
<li>Keep your account safe. You are responsible for what happens on it.</li>
<li>Do not make fake accounts or pretend to be someone else.</li>
</ul>

<h2>4. Rules</h2>
<p>You must not:</p>
<ul>
<li>Show or share nudity, sexual content or violence.</li>
<li>Bully, threaten or abuse other users.</li>
<li>Share hate speech or content against any religion, race or group.</li>
<li>Share anything illegal, or other people's private information.</li>
<li>Spam, cheat, or try to hack or harm the app.</li>
</ul>

<h2>5. Breaking the rules</h2>
<p>If you break these rules we may remove your content, stop your lives, or ban your account or device, with or without notice.</p>

<h2>6. Virtual items</h2>
<p>Gifts, frames, entries, VIP and other items in the app are for fun inside the app only. They have no value outside the app.</p>

<h2>7. Your content</h2>
<p>You own what you share. By sharing it in the app, you allow ATCLIVE to show it to other users inside the app.</p>

<h2>8. No guarantee</h2>
<p>We try to keep the app working well, but we cannot promise it will always be available or free of errors.</p>

<h2>9. Changes</h2>
<p>We may change these terms. If you keep using the app, you accept the new terms.</p>

<h2>10. Law</h2>
<p>These terms follow the laws of Bangladesh.</p>

<h2>11. Contact</h2>
<p>Email: <a href="mailto:${EMAIL}">${EMAIL}</a></p>
`;

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - ATCLIVE</title>
<style>
body{margin:0;background:#120a22;color:#e9e4f5;font-family:system-ui,-apple-system,Roboto,sans-serif;line-height:1.6}
.top{background:linear-gradient(90deg,#ff2d8a,#8b2cf5);padding:18px 20px;font-weight:800;font-size:22px;color:#fff}
.w{max-width:760px;margin:0 auto;padding:20px}
h1{font-size:26px;margin:6px 0}h2{font-size:18px;margin-top:26px;color:#ffd54a}
.d{color:#a99cc8;font-size:14px;margin-top:0}a{color:#ff7ab8}
.nav a{display:inline-block;margin-right:16px;font-weight:700}
ul{padding-left:20px}
</style></head><body>
<div class="top">ATCLIVE</div>
<div class="w">
<div class="nav"><a href="?p=privacy">Privacy Policy</a><a href="?p=terms">Terms of Use</a></div>
${body}
</div></body></html>`;
}

module.exports = (req, res) => {
  const p = String((req.query && req.query.p) || 'privacy').toLowerCase();
  const isTerms = p === 'terms';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).send(isTerms ? page('Terms of Use', TERMS) : page('Privacy Policy', PRIVACY));
};
