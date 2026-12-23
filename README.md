# Brainly Tracker

Brainly Tracker is a small Slack Socket Mode app for Brainly ambassadors to manually record answer counts, review personal totals, and share leaderboards. It uses Node.js 20+, Slack Bolt, and SQLite (`better-sqlite3`) with an append-only answer ledger so historical ranges remain queryable.

> MVP scope: this project does **not** scrape Brainly or bypass anti-bot protections. Reliable manual logging is the current source of truth.

## Features

- `/answers` slash command with today, week, month, specific month, and all-time totals.
- Positive manual logging with `/answers add <n>`.
- Corrective daily totals with `/answers set-today <n>`.
- HTTPS Brainly profile links with `/answers link <url>`.
- In-channel leaderboards for today, week, month, a specific month, or all time.
- Configurable IANA timezone boundaries via `TRACKER_TIMEZONE` (default `UTC`; `Asia/Manila` is supported).
- Append-only SQLite storage that preserves every adjustment.

## Requirements

- Node.js 20 or newer.
- A Slack app configured for Socket Mode.
- A Slack bot token and app-level token. Never commit real tokens or a database file.

## Local setup

```bash
cp .env.example .env
# Edit .env and set SLACK_BOT_TOKEN and SLACK_APP_TOKEN
npm install
npm test
npm start
```

The app uses `./brainly.db` by default. Set `DATABASE_PATH` to use another location. Set `TRACKER_TIMEZONE=Asia/Manila` if daily/weekly/monthly boundaries should follow Philippine time; all stored timestamps remain ISO UTC values.

## Slack dashboard checklist

1. Create or open the Slack app **Brainly Tracker** (App ID `A0D0G8C3ESC`).
2. Enable **Socket Mode** and create an app-level token with `connections:write`. Put the resulting `xapp-...` value in `SLACK_APP_TOKEN`.
3. Under **OAuth & Permissions**, add bot scope `commands` and `chat:write`. Install or reinstall the app, then put the `xoxb-...` bot token in `SLACK_BOT_TOKEN`.
4. Under **Slash Commands**, create `/answers` and ensure it is enabled for the app. Socket Mode does not require a public Request URL.
5. Invite the bot to channels where an in-channel leaderboard should be posted.
6. Start the app and test `/answers help`, `/answers add 1`, and `/answers leaderboard today`.

## Commands

- `/answers` or `/answers today` — your count for today.
- `/answers week` — your count for the current Monday–Sunday week.
- `/answers month` — your count for the current month.
- `/answers month YYYY-MM` — your count for a specific month.
- `/answers all` — your all-time logged count.
- `/answers add <n>` — append a positive answer delta for now.
- `/answers set-today <n>` — append the adjustment needed to make today’s total `n`.
- `/answers link <url>` — save your HTTPS Brainly profile URL.
- `/answers leaderboard [today|week|month|month YYYY-MM|all]` — post a ranked leaderboard in the channel.
- `/answers help` — show the concise command reference.

## Deployment notes

The process must stay running because it maintains a Slack Socket Mode connection. Configure the three environment values (`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, and optionally `TRACKER_TIMEZONE`) in the hosting provider’s secret/environment settings. Use a persistent disk or volume for `DATABASE_PATH`; an ephemeral filesystem will lose the SQLite ledger on restart or redeploy.

- **Render:** create a Background Worker, set the start command to `npm start`, and attach a persistent disk mounted at the directory containing `DATABASE_PATH`.
- **Railway:** deploy the repository, use `npm start` as the start command, add a volume, and point `DATABASE_PATH` at the mounted volume.
- **Fly.io:** deploy as a long-running app, set secrets with `fly secrets set`, and use a Fly Volume mounted where the SQLite database is stored. Run one app instance unless you add a database designed for multi-writer access.

For production, enable provider health/restart policies and review logs without printing token values or private user data. SQLite is appropriate for a single process and modest usage; move to a managed database before horizontally scaling workers.

## Data model

`ambassadors` stores the latest profile URL and update timestamp. `answer_logs` stores each signed delta, Slack user ID, and UTC timestamp. Totals are calculated from the ledger rather than overwriting historical rows. The schema and range helpers live in `db.js`; the test suite uses a temporary SQLite database.

## Future scheduled sync architecture

If Brainly later provides an approved API or an explicitly permitted integration, add a scheduled worker that fetches only authorized data, validates it, caches responses, and appends idempotent deltas to this ledger. A future Playwright-based adapter should run only with permission, use a cache and backoff, keep credentials in a secret manager, and never attempt to defeat CAPTCHAs, rate limits, or other anti-bot controls. Manual logging remains available as a fallback.

## Security and license

See [SECURITY.md](SECURITY.md) for private vulnerability reporting and operational guidance. This project is released under the [MIT License](LICENSE).
