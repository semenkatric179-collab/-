# Гонки в Telegram

## Проверить на компьютере
Нужен Node.js 18 или новее. В папке с файлами:

    DEV=1 node server.js

Windows (PowerShell): `$env:DEV=1; node server.js`

Открой http://localhost:3000. Второй игрок: http://localhost:3000?u=2
Чтобы принять вызов, открой http://localhost:3000?u=2&c=КОД (код из ссылки после `c_`).

## Запустить в Telegram
1. В @BotFather отправь /newbot и получи токен.
2. Размести эти файлы на хостинге с Node.js и HTTPS (Render, Railway, VPS с доменом).
3. Задай переменные BOT_TOKEN и WEBAPP_URL (адрес сайта с https://). DEV на сервере не задавай: он отключает проверку игроков.
4. Запусти `node server.js`, открой бота и нажми /start.

Токен никому не отправляй. Монеты и вызовы хранятся в db.json: хостинг должен сохранять этот файл между перезапусками.
