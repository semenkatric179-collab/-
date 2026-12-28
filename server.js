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
    res.end(fs.readFileSync(__dirname + '/index.html'));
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
