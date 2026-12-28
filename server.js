// Node 18+, без зависимостей. Переменные: BOT_TOKEN, WEBAPP_URL, PORT, DEV=1 (тест в браузере)
const http = require('http'), fs = require('fs'), crypto = require('crypto');
const { BOT_TOKEN: TOKEN, WEBAPP_URL: URL_, PORT = 3000, DEV } = process.env;
const TRACKS = [5000, 9000, 14000], STAKE = 50, PARTS = ['hood', 'wheels', 'doors'];
let db = { users: {}, ch: {} };
if (fs.existsSync('db.json')) db = JSON.parse(fs.readFileSync('db.json'));
const runs = {};
let botName = '';
const save = () => { fs.writeFileSync('db.tmp', JSON.stringify(db)); fs.renameSync('db.tmp', 'db.json'); };
const id = () => crypto.randomBytes(8).toString('hex');

async function tg(method, body) {
  if (!TOKEN) return {};
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
const notify = (uid, text) => tg('sendMessage', { chat_id: uid, text }).catch(() => {});

// Проверка подписи Telegram, чтобы никто не выдал себя за другого
function auth(initData, devId) {
  if (DEV) return { id: 'dev' + (devId || 1), first_name: 'Тест ' + (devId || 1) };
  const p = new URLSearchParams(initData);
  const hash = p.get('hash'); p.delete('hash');
  const str = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(TOKEN || '').digest();
  const good = crypto.createHmac('sha256', key).update(str).digest('hex');
  if (!TOKEN || hash !== good || Date.now() / 1000 - p.get('auth_date') > 86400) throw Error('Открой игру заново через бота');
  return JSON.parse(p.get('user'));
}

function handle(b) {
  const tu = auth(b.initData, b.devId), uid = String(tu.id);
  const u = db.users[uid] ||= { coins: 100, hood: 0, wheels: 0, doors: 0 };
  u.name = tu.first_name;
  let extra = {};
  if (b.action === 'upgrade') {
    if (!PARTS.includes(b.part) || u[b.part] >= 5) throw Error('Уже максимум');
    const cost = 60 * (u[b.part] + 1);
    if (u.coins < cost) throw Error('Не хватает монет');
    u.coins -= cost; u[b.part]++;
  } else if (b.action === 'start') {
    let track = [0, 1, 2].includes(b.track) ? b.track : 0, seed = crypto.randomInt(1e9), ch = null;
    if (b.ch || b.pvp) {
      if (b.ch) {
        const c = db.ch[b.ch];
        if (!c || c.state !== 'open') throw Error('Вызов уже недоступен');
        if (c.a.uid === uid) throw Error('Это твой вызов, отправь его сопернику');
      }
      if (u.coins < STAKE) throw Error(`Для гонки нужно ${STAKE} монет`);
      u.coins -= STAKE;
      if (b.ch) {
        ch = b.ch; const c = db.ch[ch];
        c.state = 'busy'; c.b = { uid }; c.at = Date.now(); ({ track, seed } = c);
      } else {
        ch = id();
        db.ch[ch] = { state: 'new', track, seed, a: { uid }, at: Date.now() };
      }
    }
    const run = id();
    runs[run] = { uid, track, ch, t0: Date.now() };
    extra = { run, track, seed, ch };
  } else if (b.action === 'finish') {
    const r = runs[b.run];
    if (!r || r.uid !== uid) throw Error('Заезд не найден');
    delete runs[b.run];
    const len = TRACKS[r.track], vmax = 220 + 30 * u.hood + 25 * u.wheels, time = Number(b.time);
    if (!(time >= len / vmax * 0.98 && time <= (Date.now() - r.t0) / 1000 + 1)) throw Error('Результат отклонён');
    const got = Math.max(0, Math.min(Math.floor(b.coins) || 0, Math.floor(len / 400)));
    u.coins += got * 5;
    extra = { earned: got * 5, time };
    const c = r.ch && db.ch[r.ch];
    if (c && c.state === 'new' && c.a.uid === uid) {
      c.a.time = time; c.state = 'open';
      extra.link = `https://t.me/${botName || 'YOUR_BOT'}?start=c_${r.ch}`;
      extra.ch = r.ch;
    } else if (c && c.state === 'busy' && c.b.uid === uid) {
      const a = db.users[c.a.uid];
      c.state = 'done';
      if (time === c.a.time) { a.coins += STAKE; u.coins += STAKE; extra.result = 'tie'; }
      else {
        const won = time < c.a.time;
        (won ? u : a).coins += STAKE * 2;
        extra.result = won ? 'win' : 'lose'; extra.rival = c.a.time;
        notify(c.a.uid, `${u.name} принял вызов: ${time.toFixed(2)} с против твоих ${c.a.time.toFixed(2)} с. ${won ? 'Ты проиграл.' : `Победа! +${STAKE * 2} монет`}`);
      }
    }
  }
  save();
  return { user: u, ...extra };
}

// Брошенные гонки: кто принял и не доехал за 10 минут, проиграл; непринятый вызов возвращает ставку через сутки
setInterval(() => {
  for (const c of Object.values(db.ch)) {
    const age = Date.now() - c.at;
    if (c.state === 'busy' && age > 6e5) { db.users[c.a.uid].coins += STAKE * 2; c.state = 'done'; }
    if (c.state === 'open' && age > 864e5) { db.users[c.a.uid].coins += STAKE; c.state = 'done'; }
  }
  save();
}, 60000);

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api') {
    let s = '';
    req.on('data', d => { s += d; if (s.length > 1e4) req.destroy(); });
    req.on('end', () => {
      let out, code = 200;
      try { out = handle(JSON.parse(s)); } catch (e) { code = 400; out = { error: e.message }; }
      res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
    });
  } else {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  }
}).listen(PORT, () => console.log('http://localhost:' + PORT));

async function bot() {
  botName = (await tg('getMe', {})).result?.username || '';
  await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Играть', web_app: { url: URL_ } } });
  let offset = 0;
  for (;;) {
    try {
      const { result = [] } = await tg('getUpdates', { offset, timeout: 30 });
      for (const up of result) {
        offset = up.update_id + 1;
        const m = up.message;
        if (!m?.text?.startsWith('/start')) continue;
        const ch = m.text.split(' ')[1]?.match(/^c_([a-f0-9]+)$/)?.[1];
        await tg('sendMessage', {
          chat_id: m.chat.id,
          text: ch ? 'Тебя вызывают на гонку!' : 'Прокачай машину и обгони всех.',
          reply_markup: { inline_keyboard: [[{ text: ch ? 'Принять вызов' : 'Играть', web_app: { url: URL_ + (ch ? '?c=' + ch : '') } }]] } });
      }
    } catch (e) { console.error(e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
}
if (TOKEN && URL_) bot().catch(e => console.error(e));

// Экран игры
function page() {/*
<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>Гараж и трасса</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<link href="https://fonts.googleapis.com/css2?family=Russo+One&display=swap" rel="stylesheet">
<style>
:root{--road:#2b303a;--line:#ffd23f;--sign:#1d5fa8;--paper:#fff}
*{box-sizing:border-box}
body{margin:0;background:var(--road);color:var(--paper);font:16px 'Russo One',system-ui,sans-serif}
#menu{max-width:430px;margin:auto;padding:16px}
header{display:flex;justify-content:space-between;border-bottom:4px dashed var(--line);padding-bottom:10px}
canvas{display:block;margin:auto;touch-action:none}
button{font:inherit;width:100%;margin-top:8px;padding:13px;border:2px solid var(--paper);border-radius:8px;background:var(--sign);color:var(--paper)}
button:disabled{opacity:.45}
h2{font-size:18px;margin:22px 0 4px}
#game{display:none;position:fixed;inset:0;background:var(--road)}
#hud{position:fixed;top:calc(10px + env(safe-area-inset-top));left:0;right:0;text-align:center;pointer-events:none;text-shadow:0 2px 4px #000}
</style>
</head>
<body>
<div id="menu">
  <header><span id="name">Гараж</span><span id="coins"></span></header>
  <canvas id="garage" width="200" height="170"></canvas>
  <div id="msg" role="status"></div>
  <div id="extra"></div>
  <h2>Прокачка</h2><div id="shop"></div>
  <h2>Трасса</h2><div id="tracks"></div>
</div>
<div id="game"><canvas id="c"></canvas><div id="hud"></div></div>
<script>
const tg = window.Telegram?.WebApp; tg?.ready(); tg?.expand();
const $ = i => document.getElementById(i), qs = new URLSearchParams(location.search);
const TRACKS = [['Город',5000],['Шоссе',9000],['Горы',14000]];
const PARTS = {hood:'Капот и мотор: скорость',wheels:'Колёса: скорость',doors:'Лёгкие двери: разгон'};
let user, track = 0, challenge = qs.get('c'), busy = false, G = null;

async function api(action, data = {}) {
  const r = await fetch('/api', {method:'POST', body: JSON.stringify({action, initData: tg?.initData, devId: qs.get('u'), ...data})});
  const j = await r.json();
  if (j.error) throw Error(j.error);
  user = j.user; return j;
}
function button(box, text, fn, off) {
  const b = document.createElement('button');
  b.textContent = text; b.disabled = off; b.onclick = fn; $(box).append(b);
}
const say = t => $('msg').textContent = t;

function car(x, px, py, u, color) {
  const w = 7 + u.wheels;
  x.fillStyle = '#0c0d10';
  for (const dx of [-27, 27 - w]) for (const dy of [-32, 16]) x.fillRect(px + dx, py + dy, w, 22);
  x.fillStyle = color; x.beginPath(); x.roundRect(px - 21, py - 44, 42, 86, 12); x.fill();
  x.fillStyle = '#9fd3ff'; x.fillRect(px - 15, py - 14, 30, 14); x.fillRect(px - 14, py + 20, 28, 8);
  x.fillStyle = '#fff'; for (let i = 0; i < u.hood; i++) x.fillRect(px - 12, py - 39 + i * 4, 24, 2);
  x.fillStyle = u.doors ? '#ffd23f' : '#0006';
  x.fillRect(px - 21, py - 6, 3, 22); x.fillRect(px + 18, py - 6, 3, 22);
}

function menu() {
  G = null; $('game').style.display = 'none'; $('menu').style.display = 'block';
  $('name').textContent = user.name; $('coins').textContent = user.coins + ' монет';
  const x = $('garage').getContext('2d');
  x.clearRect(0,0,200,170); x.save(); x.translate(100,85); x.scale(1.7,1.7); car(x,0,0,user,'#e8453c'); x.restore();
  for (const i of ['shop','tracks','extra']) $(i).innerHTML = '';
  for (const [k, label] of Object.entries(PARTS)) {
    const lv = user[k], cost = 60 * (lv + 1);
    button('shop', `${label}. ${lv}/5${lv < 5 ? ', ' + cost + ' монет' : ''}`,
      () => api('upgrade', {part:k}).then(menu).catch(e => say(e.message)), lv >= 5 || user.coins < cost);
  }
  if (challenge) return button('tracks', 'Принять вызов (ставка 50)', () => start({ch: challenge}));
  TRACKS.forEach(([n], i) => button('tracks', (i === track ? '✓ ' : '') + n, () => { track = i; menu(); }));
  button('tracks', 'Заехать за монетами', () => start({track}));
  button('tracks', 'Вызвать игрока (ставка 50)', () => start({track, pvp:true}));
}

function rng(a) { return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t ^= t + Math.imul(t ^ t >>> 7, 61 | t); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

async function start(opt) {
  if (busy) return; busy = true;
  try {
    const s = await api('start', opt), len = TRACKS[s.track][1], r = rng(s.seed), items = [];
    for (let i = 1; i <= Math.floor(len / 400); i++) items.push({d: i * 400, lane: r() * 3 | 0, coin: true});
    for (let d = 890; d < len - 200; d += 600) items.push({d, lane: r() * 3 | 0});
    challenge = null; say('');
    $('menu').style.display = 'none'; $('game').style.display = 'block';
    const c = $('c'); c.width = Math.min(innerWidth, 430); c.height = innerHeight;
    G = {run: s.run, len, items, lane: 1, px: c.width / 2, d: 0, v: 0, t: -3, coins: 0, last: performance.now()};
    requestAnimationFrame(loop);
  } catch (e) { say(e.message); }
  busy = false;
}

function loop(now) {
  const g = G; if (!g) return;
  const dt = Math.max(0, Math.min((now - g.last) / 1000, .05)); g.last = now; g.t += dt;
  const c = $('c'), x = c.getContext('2d'), W = c.width, H = c.height, lw = W / 3, y = H - 140;
  if (g.t > 0) {
    g.v = Math.min(220 + 30 * user.hood + 25 * user.wheels, g.v + (90 + 50 * user.doors) * dt);
    g.d += g.v * dt;
  }
  g.px += ((g.lane + .5) * lw - g.px) * Math.min(1, dt * 14);
  x.fillStyle = '#2b303a'; x.fillRect(0,0,W,H);
  x.fillStyle = '#fff8';
  for (let l = 1; l < 3; l++) for (let k = -80 + g.d % 80; k < H; k += 80) x.fillRect(l * lw - 3, k, 6, 40);
  x.fillStyle = '#fff'; x.fillRect(0, y - (g.len - g.d) - 45, W, 16);
  for (const it of g.items) {
    const iy = y - (it.d - g.d), ix = (it.lane + .5) * lw;
    if (!it.used && Math.abs(iy - y) < 50 && Math.abs(ix - g.px) < 40) {
      it.used = true;
      if (it.coin) g.coins++; else { g.v *= .35; tg?.HapticFeedback?.impactOccurred('heavy'); }
    }
    if (it.coin && it.used) continue;
    x.fillStyle = it.coin ? '#ffd23f' : '#ff7a1a'; x.beginPath();
    if (it.coin) x.arc(ix, iy, 15, 0, 7); else { x.moveTo(ix, iy - 24); x.lineTo(ix + 24, iy + 18); x.lineTo(ix - 24, iy + 18); }
    x.fill();
  }
  car(x, g.px, y, user, '#e8453c');
  $('hud').textContent = g.t < 0 ? Math.ceil(-g.t) : `${g.t.toFixed(1)} с   монет ${g.coins}   ${Math.min(100, g.d / g.len * 100 | 0)}%`;
  if (g.d >= g.len) return finish(g);
  requestAnimationFrame(loop);
}

async function finish(g) {
  G = null;
  try {
    const r = await api('finish', {run: g.run, time: g.t, coins: g.coins});
    menu();
    let t = `Финиш за ${r.time.toFixed(2)} с, собрано ${r.earned} монет. `;
    if (r.result) t += {win:'Победа! +100 монет', lose:`Соперник быстрее: ${r.rival?.toFixed(2)} с`, tie:'Ничья, ставка возвращена'}[r.result];
    say(t);
    if (r.link) button('extra', 'Отправить вызов другу', () => {
      const url = 'https://t.me/share/url?url=' + encodeURIComponent(r.link) + '&text=' + encodeURIComponent(`Обгони мои ${r.time.toFixed(2)} с!`);
      tg?.initData ? tg.openTelegramLink(url) : say(r.link);
    });
  } catch (e) { menu(); say(e.message); }
}

const steer = n => { if (G) G.lane = Math.max(0, Math.min(2, G.lane + n)); };
$('c').onpointerdown = e => steer(e.offsetX < $('c').width / 2 ? -1 : 1);
onkeydown = e => e.key === 'ArrowLeft' ? steer(-1) : e.key === 'ArrowRight' && steer(1);
tg?.disableVerticalSwipes?.();
api('me').then(menu).catch(e => say(e.message));
</script>
</body>
</html>
*/}
const PAGE = page.toString().slice(page.toString().indexOf('/*') + 2, page.toString().lastIndexOf('*/')).trim();
