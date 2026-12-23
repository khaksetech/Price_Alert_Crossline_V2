# Crossline

A crypto chart where you draw trend lines and horizontal lines, and get an alert when price hits them. It runs on free Vercel and free Render, and it does not lose alerts when Render sleeps.

## How alerts survive when Render sleeps

- Lines and alerts are saved in a database outside Render, so sleeping deletes nothing.
- Each alert remembers the last moment it was checked.
- When Render wakes up, it downloads the Binance price history for the time it was asleep and checks every line against it.
- If price touched your line, even for one second, you get the alert with the exact time of the hit.
- The same check runs after a restart, a new deploy, or a lost connection to Binance.

## How fast you get an alert

| Setup | When the alert arrives |
| --- | --- |
| Render is awake | A few seconds after the hit |
| Render is asleep, with the Vercel wake-up (already included) | Usually within about 30 minutes |
| Render is asleep, nothing wakes it | When you open the app |
| Free pinger every 10 minutes (step 6) | A few seconds, day and night |

## Put it online

You need free accounts on GitHub, Neon, Render and Vercel.

**1. GitHub**
- Make a new private repository and upload this folder.

**2. Neon (the database)**
- Go to neon.com and create a project. Choose the Singapore region.
- Copy the connection string. It starts with `postgresql://`.
- Do not use Render's own free database. It expires after 30 days.

**3. Telegram bot (best way to get alerts on your phone)**
- In Telegram, open @BotFather and send `/newbot`.
- Copy the token it gives you.

**4. Render (the alert server)**
- Choose New, then Blueprint, then your repository.
- Fill in:
  - `DATABASE_URL`: the text from Neon
  - `TELEGRAM_BOT_TOKEN`: the token from BotFather
  - `WEB_URL`: write `https://example.com` for now
  - `INVITE_CODE`: a secret word, so only people you tell can join
- When it is running, copy its address, like `https://crossline-server.onrender.com`.

**5. Vercel (the chart app)**
- Choose Add New, then Project, then your repository.
- Set **Root Directory** to `web`.
- Add the environment variable `VITE_API_URL` with your Render address.
- Deploy, then copy your Vercel address.
- Go back to Render, change `WEB_URL` to your Vercel address, and save.

**6. Alerts in seconds, all day (optional)**
- Make a free account at cron-job.org.
- Add a job that opens `https://YOUR-RENDER-ADDRESS/wake` every 10 minutes.
- Render then never sleeps. One server running all month uses about 744 of your 750 free hours, so keep only one free server in that Render workspace.

Then open your Vercel address, create an account, and choose "Telegram" in the left menu.

## Try it on your computer

You need Node.js 22 or newer. No database is needed.

```
cd server
npm install
npm run dev
```

In a second window:

```
cd web
npm install
npm run dev
```

Open http://localhost:5173

## Tests

```
cd server
npm test
```

This starts the real server, kills it, moves the price through a line, starts it again, and checks that the alert arrives with the right time.

## Good to know

- The small status at the bottom of the menu tells the truth: "Alerts are live" means your lines are really being checked. "Can't read Binance prices" means alerts will come late.
- An empty bell on a line means the alert is still being saved. A gold bell means it is on.
- The Spot and Futures tabs show the same coin on Binance Spot and on Binance USDT perpetual Futures. Prices differ a little, so each market keeps its own lines and alerts.
- Futures alerts need a server location that Binance Futures accepts. Open `https://YOUR-RENDER-ADDRESS/check` to see if yours is accepted. If not, the app says "Futures alerts don't work". Spot alerts are not affected.
- An alert fires once. Choose "Set alert again" to use the line again.
- "Clear history" in Alert Logs deletes past hits from the database. Lines and active alerts stay.
- Moving a line moves its alert too. Only prices after the move count.
- Your watchlist is saved to your account, so it is the same on every device.
- Select a line and press the lock to keep that line in place, so you can't move it by mistake. Its alert keeps working. The lock is saved to your account.
- There are two trend tools. "Trend line" keeps going to the right. "Fixed trend line" stops at both points, and its alert works only until the second point.
- Binance has no 45-minute candles, so each one is built from three 15-minute candles.
- Price Alerts (Crosses above / Crosses below) need the right direction. If price is already above your price, "Crosses above" waits until price goes under it and comes back up.
- Set "Candle close" to a timeframe (1m to 1w) and the alert waits until a candle of that length closes above or below your price. A quick spike does not count. If price is already past your price, the next close there counts. Candles close at the same times as on Binance (UTC).
- Trend lines are straight on a normal price scale, not a log scale.
- There is no "forgot password" yet.
- The Vercel wake-up uses Vercel Schedules, which is still in beta. If a deploy complains about it, delete the `schedules` part of `web/vercel.json` and use step 6.

## Where things are

| File | Job |
| --- | --- |
| `server/src/scan.ts` | Finds the first hit in past prices |
| `server/src/engine.ts` | Watches live prices and fills the gaps |
| `server/src/futures.ts` | Futures prices, live and past |
| `server/src/app.ts` | Accounts, lines and alerts |
| `server/src/telegram.ts` | Telegram messages |
| `web/src/chart/` | The chart and drawing tools |
| `web/src/ui/` | Screens: menu, chart page, lists, sign-in |
| `web/src/styles.css` | All colors and styles. Change the colors at the top |
| `web/src/server.ts` | Saves changes, even while Render is waking up |
| `web/api/wake.js` | Vercel's wake-up call to Render |
