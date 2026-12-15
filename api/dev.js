// Developer console. Only the page lives here; every action goes to /api/admin with the DEV_KEY password.
module.exports = (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.status(200).send(PAGE);
};

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>ATCLIVE Developer</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#f3f2fb;color:#26215c;font-size:14px}
button{font:inherit;cursor:pointer;border:none}
input,select{font:inherit}
.top{background:#26215c;color:#eeedfe;padding:14px 16px;display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:5}
.logo{width:34px;height:34px;border-radius:9px;background:#534ab7;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px}
.top small{display:block;color:#cecbf6;font-size:11px}
.top .r{margin-left:auto;background:#534ab7;color:#fff;border-radius:8px;padding:6px 10px;font-size:12px}
.main{padding:14px;max-width:640px;margin:0 auto}
.card{background:#fff;border-radius:16px;padding:16px;margin-bottom:14px;box-shadow:0 2px 10px rgba(40,40,90,.06)}
.card h2{font-size:15px;margin-bottom:4px;display:flex;align-items:center;gap:6px}
.sub{font-size:12px;color:#8a8aa0;margin-bottom:10px}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;border-top:1px solid #f0eff7}
.row:first-of-type{border-top:none}
.row b{font-weight:600}
label.f{display:block;font-size:12px;color:#6b6b80;margin:10px 0 4px}
input.t{width:100%;border:1px solid #dcdce8;border-radius:10px;padding:10px 12px;background:#fff}
.btn{background:#534ab7;color:#fff;border-radius:10px;padding:10px 14px;font-weight:500}
.btn.g{background:#1d9e75}.btn.r{background:#d64545}.btn.l{background:#eeedfe;color:#3c3489}
.w{width:100%;margin-top:10px}
.sw{position:relative;display:inline-block;width:42px;height:24px;flex-shrink:0}
.sw input{opacity:0;width:0;height:0}
.sw span{position:absolute;inset:0;background:#d5d5e0;border-radius:24px;transition:.2s}
.sw span:before{content:'';position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.2s}
.sw input:checked+span{background:#1d9e75}
.sw input:checked+span:before{transform:translateX(18px)}
.pill{font-size:11px;border-radius:6px;padding:2px 8px;font-weight:600}
.on{background:#e3f6f2;color:#0d7a62}.off{background:#fde8e8;color:#c0392b}.warn{background:#fff1dc;color:#9a5b00}
.stats{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.stat{background:#f3f2fb;border-radius:12px;padding:10px}
.stat b{display:block;font-size:18px}
.stat span{font-size:11px;color:#6b6b80}
.bar{height:8px;border-radius:4px;background:#ececf3;overflow:hidden;margin-top:6px}
.bar div{height:100%;background:#7f77dd}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.feat{display:flex;align-items:center;justify-content:space-between;border:1px solid #ececf3;border-radius:10px;padding:8px 10px;font-size:13px}
.log{font-size:12px;border-top:1px solid #f0eff7;padding:7px 0;display:flex;justify-content:space-between;gap:8px}
.log small{color:#8a8aa0;white-space:nowrap}
.login{max-width:360px;margin:16vh auto 0;padding:0 18px}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#26215c;color:#fff;padding:10px 16px;border-radius:10px;font-size:13px;z-index:50;display:none;max-width:90%}
.danger{border:2px solid #f4c3c3}
</style>
</head>
<body>
<div id="app"></div>
<div class="toast" id="toast"></div>
<script>
var KEY = null;
try { KEY = sessionStorage.getItem('atcDev'); } catch (e) {}
var S = null;
var FEAT = [['games', 'Games'], ['store', 'Store'], ['rewards', 'Rewards'], ['salary', 'Salary'], ['rockets', 'Rocket Box'], ['themes', 'Themes']];
var ACT = { add_coins: 'Added coins', set_coins: 'Edited coins', set_ban: 'Ban change', set_device_ban: 'Device ban change',
  create_agency_full: 'Created agency', create_reseller_full: 'Created reseller', create_subadmin: 'Created staff login',
  remove_agency: 'Removed agency', set_reseller: 'Coin trader change', set_host: 'Host change', salary_pay: 'Paid salary',
  salary_save: 'Changed salary plan', store_give: 'Gave store item', title_save: 'Gave title', staff_remove: 'Removed login',
  staff_update: 'Changed login', save_reward: 'Changed reward', reseller_send: 'Reseller sent coins', agency_decide: 'Agency host decision' };

function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function fmt(n) { return Math.round(Number(n) || 0).toLocaleString('en-US'); }
function toast(m) { var t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(window._t); window._t = setTimeout(function () { t.style.display = 'none'; }, 2800); }
function when(ts) { if (!ts) return ''; var d = new Date(ts); return d.toLocaleDateString('en-GB') + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
function dateStr(ts) { if (!ts) return ''; var d = new Date(ts + 6 * 3600000); return d.toISOString().slice(0, 10); }

function api(action, data) {
  var body = data || {};
  body.action = action;
  body.devKey = KEY;
  return fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 403) { logout(); throw new Error('Wrong developer password'); }
        if (!r.ok) throw new Error(j.error || ('Error ' + r.status));
        return j;
      });
    });
}

function showLogin() {
  $('app').innerHTML = '<div class="login"><div class="card"><div class="logo" style="color:#fff;width:44px;height:44px">AT</div>' +
    '<h2 style="margin-top:12px;font-size:20px">Developer login</h2><div class="sub">Only for the app owner</div>' +
    '<input class="t" id="pw" type="password" placeholder="Developer password" autocomplete="current-password">' +
    '<button class="btn w" onclick="doLogin()">Log in</button></div></div>';
  $('pw').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
}
function doLogin() {
  var v = $('pw').value.trim();
  if (!v) { toast('Enter the password'); return; }
  KEY = v;
  load(true);
}
function logout() { KEY = null; try { sessionStorage.removeItem('atcDev'); } catch (e) {} showLogin(); }

function load(save) {
  api('dev_status').then(function (d) {
    if (save) { try { sessionStorage.setItem('atcDev', KEY); } catch (e) {} }
    S = d;
    draw();
  }).catch(function (e) { toast(e.message); });
}

function sw(id, on) { return '<label class="sw"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '><span></span></label>'; }

function draw() {
  var c = S.config;
  var left = c.until ? Math.ceil((c.until - Date.now()) / 86400000) : null;
  var pct = c.coinLimit ? Math.min(100, Math.round(S.used * 100 / c.coinLimit)) : 0;
  var h = '<div class="top"><div class="logo">AT</div><div><b>Developer</b><small>Owner of ATCLIVE</small></div>' +
    '<button class="r" onclick="load()">Refresh</button></div><div class="main">';

  h += '<div class="card"><div class="stats">' +
    '<div class="stat"><b>' + fmt(S.users) + '</b><span>Users</span></div>' +
    '<div class="stat"><b>' + fmt(S.live) + '</b><span>Live now</span></div>' +
    '<div class="stat"><b>' + (c.appOff ? '<span class="pill off">STOPPED</span>' : '<span class="pill on">RUNNING</span>') + '</b><span>App</span></div>' +
    '<div class="stat"><b>' + (c.ceoLogin && !S.expired ? '<span class="pill on">OPEN</span>' : '<span class="pill off">LOCKED</span>') + '</b><span>CEO dashboard</span></div>' +
    '</div></div>';

  h += '<div class="card"><h2>&#128273; Rent and license</h2><div class="sub">When the date passes, the app and the CEO dashboard stop by themselves (Auto stop).</div>' +
    '<label class="f">CEO name</label><input class="t" id="d_name" value="' + esc(c.ceoName) + '" placeholder="Rahim Media">' +
    '<label class="f">Rent paid until</label><input class="t" id="d_until" type="date" value="' + esc(dateStr(c.until)) + '">' +
    (left !== null ? '<div class="sub" style="margin-top:6px">' + (left > 0 ? left + ' days left' : '<b style="color:#c0392b">Rent ended</b>') + '</div>' : '<div class="sub" style="margin-top:6px">No date = never ends</div>') +
    '<div class="row"><span>Auto stop when rent ends</span>' + sw('d_auto', c.autoStop) + '</div></div>';

  h += '<div class="card"><h2>&#9881; Master switches</h2>' +
    '<div class="row"><div><b>Whole app</b><div class="sub" style="margin:0">Off = every phone sees the message below</div></div>' +
    '<button class="btn ' + (c.appOff ? 'g' : 'r') + '" onclick="appSwitch(' + (c.appOff ? 'true' : 'false') + ')">' + (c.appOff ? 'Turn ON' : 'Turn OFF') + '</button></div>' +
    '<label class="f">Message when the app is off</label><input class="t" id="d_msg" maxlength="200" value="' + esc(c.msg) + '">' +
    '<div class="row" style="margin-top:6px"><div><b>CEO dashboard</b><div class="sub" style="margin:0">Off = CEO and all staff logins are locked</div></div>' + sw('d_ceo', c.ceoLogin) + '</div></div>';

  h += '<div class="card"><h2>&#129689; Limits</h2>' +
    '<label class="f">Coins CEO can add per month (0 = no limit)</label><input class="t" id="d_lim" inputmode="numeric" value="' + (c.coinLimit || 0) + '">' +
    '<div class="sub" style="margin-top:6px">Used in ' + esc(S.month) + ': <b>' + fmt(S.used) + '</b>' + (c.coinLimit ? ' of ' + fmt(c.coinLimit) : '') + '</div>' +
    (c.coinLimit ? '<div class="bar"><div style="width:' + pct + '%"></div></div>' : '') +
    '<label class="f">Most staff logins (0 = no limit)</label><input class="t" id="d_staff" inputmode="numeric" value="' + (c.maxStaff || 0) + '">' +
    '<div class="sub" style="margin-top:6px">Now: ' + S.staff + ' logins (agencies, resellers, staff)</div></div>';

  h += '<div class="card"><h2>&#10024; What the CEO gets</h2><div class="sub">Off = the page is gone from the CEO dashboard</div><div class="grid2">';
  FEAT.forEach(function (f) { h += '<div class="feat"><span>' + f[1] + '</span>' + sw('f_' + f[0], c.features[f[0]] !== false) + '</div>'; });
  h += '</div><div class="row" style="margin-top:6px"><div><b>CEO can change games</b><div class="sub" style="margin:0">Off = CEO sees Game Control but cannot change it</div></div>' + sw('d_gedit', c.gameEdit) + '</div></div>';

  h += '<button class="btn g w" style="margin:0 0 14px" onclick="saveAll()">Save settings</button>';

  h += '<div class="card"><h2>&#128736; Tools</h2>' +
    '<button class="btn l w" onclick="openPanel()">Open full dashboard (all CEO pages + App Update)</button>' +
    '<button class="btn l w" onclick="backup()">Download backup (all data)</button></div>';

  h += '<div class="card"><h2>&#128231; CEO login</h2><div class="sub">The CEO logs in with this Gmail and password. Change them any time.</div>' +
    '<div class="sub" style="margin:0">Now: ' + (c.ceoEmail ? '<b>' + esc(c.ceoEmail) + '</b>' : 'no Gmail set (old password login)') + '</div>' +
    '<label class="f">CEO Gmail</label><input class="t" id="c_em" type="email" autocomplete="off" value="' + esc(c.ceoEmail || '') + '" placeholder="ceo@gmail.com">' +
    '<label class="f">New CEO password (at least 6 characters)</label><input class="t" id="c_pw" type="text" autocomplete="off" placeholder="New password">' +
    '<button class="btn w" onclick="ceoLogin()">Save CEO login</button></div>';

  h += '<div class="card"><h2>&#128221; CEO activity</h2><div class="sub">Every change made by the CEO and staff. They cannot delete this.</div>';
  if (!S.log.length) h += '<div class="sub">Nothing yet</div>';
  S.log.forEach(function (l) {
    h += '<div class="log"><div><b>' + esc(ACT[l.action] || l.action) + '</b>' + (l.sid ? ' &middot; ID ' + esc(l.sid) : '') +
      (l.amount ? ' &middot; ' + esc(l.amount) : '') + '<br><small>' + esc(l.role) + (l.name ? ' ' + esc(l.name) : '') + '</small></div><small>' + esc(when(l.ts)) + '</small></div>';
  });
  h += '</div>';

  h += '<div class="card danger"><h2 style="color:#c0392b">&#9888; Stop everything</h2><div class="sub">Turns the app off for everyone and locks the CEO dashboard right now.</div>' +
    '<button class="btn r w" onclick="stopAll()">Stop everything now</button></div>';
  h += '<button class="btn l w" style="margin-bottom:30px" onclick="logout()">Log out</button></div>';
  $('app').innerHTML = h;
}

function readCfg() {
  var f = {};
  FEAT.forEach(function (x) { f[x[0]] = $('f_' + x[0]).checked; });
  return { ceoName: $('d_name').value.trim(), until: $('d_until').value, autoStop: $('d_auto').checked, ceoLogin: $('d_ceo').checked,
    coinLimit: $('d_lim').value.replace(/[^0-9]/g, ''), maxStaff: $('d_staff').value.replace(/[^0-9]/g, ''), features: f, gameEdit: $('d_gedit').checked };
}
function saveAll() {
  var cfg = readCfg();
  var restart = S.config.appOff && S.expired && cfg.until && new Date(cfg.until + 'T23:59:59+06:00').getTime() > Date.now() &&
    confirm('Rent date moved forward. Turn the app back on too?');
  api('dev_save', { config: cfg, restart: !!restart }).then(function () { toast('Saved'); load(); }).catch(function (e) { toast(e.message); });
}
function appSwitch(on) {
  if (!on && !confirm('Turn the app OFF for every user?')) return;
  api('dev_app', { on: on, msg: $('d_msg').value }).then(function () { toast(on ? 'App is ON' : 'App is OFF'); load(); }).catch(function (e) { toast(e.message); });
}
function stopAll() {
  if (!confirm('Stop the app for everyone AND lock the CEO dashboard?')) return;
  api('dev_stop_all', { msg: $('d_msg').value }).then(function () { toast('Everything stopped'); load(); }).catch(function (e) { toast(e.message); });
}
function ceoLogin() {
  var em = $('c_em').value.trim(), p = $('c_pw').value;
  if (!em) { toast('Enter the CEO Gmail'); return; }
  if (p.length < 6) { toast('Password must be at least 6 characters'); return; }
  if (!confirm('Save new CEO login? Gmail: ' + em + ' - Password: ' + p)) return;
  api('dev_ceo_login', { email: em, password: p }).then(function () { toast('CEO login saved'); load(); }).catch(function (e) { toast(e.message); });
}
function openPanel() {
  try { sessionStorage.setItem('atcAuth', JSON.stringify({ devKey: KEY })); } catch (e) {}
  location.href = '/api/admin';
}
function backup() {
  toast('Preparing backup...');
  api('dev_backup').then(function (d) {
    var blob = new Blob([JSON.stringify(d.data)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'atclive-backup-' + d.when.slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    toast('Backup downloaded');
  }).catch(function (e) { toast(e.message); });
}

if (KEY) load(false); else showLogin();
</script>
</body>
</html>`;
