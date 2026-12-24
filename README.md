# Brainly Tracker

Brainly Tracker is a Slack Socket Mode app for Brainly ambassadors. Each ambassador links a public Brainly profile, opens a one-time browser sync page while viewing that profile, and sends the visible answer count to Slack. The app stores historical snapshots so the team can compare answers made during the last 7, 14, 30, 60, or 90 days instead of only seeing a lifetime account total.

The browser helper reads only the visible `answers` count from the ambassador's own Brainly page. It does not collect passwords, cookies, or session tokens, and it does not bypass CAPTCHAs, rate limits, or anti-bot controls.

## Features

- `/answers link <url>` saves a Brainly profile and creates a one-time sync link.
- `/answers tutorial` returns the public step-by-step usage guide.
- The sync page provides a **Sync to Slack** bookmarklet for use on the Brainly profile page.
- `/answers` shows the latest synced Brainly count.
- `/answers sync` creates a fresh 30-minute sync link.
- `/answers week|2 weeks|month|2 months|3 months` shows your answer progress for that period.
- `/answers leaderboard [week|2 weeks|month|2 months|3 months]` posts period progress in-channel.
- Historical sync snapshots are retained to calculate progress between two counts.
- One-time tokens are hashed in Supabase Postgres and expire after 30 minutes.
- Manual `/answers add <n>` and `/answers set-today <n>` remain available as a fallback.

## Requirements

- Node.js 20 or newer.
- A Slack app configured for Socket Mode.
- A public HTTPS deployment URL. The browser running on `brainly.ph` must be able to call the sync endpoint.
- A Supabase Postgres project for persistent data.

## Local setup

```bash
cp .env.example .env
# Set SLACK_BOT_TOKEN, SLACK_APP_TOKEN, and PUBLIC_APP_URL
npm install
npm test
npm start
```

Set `PUBLIC_APP_URL` to the externally reachable HTTPS URL of the deployed app, for example `https://brainly-tracker.example.com`. Do not use `localhost` for real Slack users. Set `SUPABASE_URL` and the server-only `SUPABASE_SERVICE_ROLE_KEY`; never expose the service key in the browser. `PORT` defaults to `10000` on Render.

## Slack dashboard checklist

1. Open the Slack app **Brainly Tracker** (App ID `A0CV20WBF6W`).
2. Enable **Socket Mode** and create an app-level token with `connections:write`. Put the `xapp-...` value in `SLACK_APP_TOKEN`.
3. Under **OAuth & Permissions**, add bot scopes `commands` and `chat:write`. Install or reinstall the app, then put the `xoxb-...` token in `SLACK_BOT_TOKEN`.
4. Under **Slash Commands**, create `/answers`. Socket Mode does not require a public Request URL.
5. Invite the bot to channels where the leaderboard should be posted.

## Ambassador workflow

1. In Slack, run:

   ```text
   /answers link https://brainly.ph/app/profile/44277290
   ```

2. Open the one-time link returned by Slack.
3. Drag **Sync to Slack** to the browser bookmarks bar.
4. Open the linked Brainly profile in the same browser.
5. Click the **Sync to Slack** bookmarklet. It reads the visible answer count and sends only the profile URL and count to the app.
6. Run `/answers week` to see your answers made during the last 7 days.
7. Run `/answers leaderboard 2 weeks` to publish everyone’s progress during the last 14 days.

If the link expires, run `/answers sync` to create a new one. Each ambassador must complete the browser sync from their own Brainly profile; this is intentional because the deployed server cannot access Brainly profiles directly.

## Commands

- `/answers tutorial` — open the complete browser-sync and leaderboard tutorial at `PUBLIC_APP_URL/tutorial`.
- `/answers link <url>` — save a public Brainly profile and create a sync link.
- `/answers sync` — create a fresh one-time sync link.
- `/answers` — show the latest lifetime account count from the latest sync.
- `/answers week|2 weeks|month|2 months|3 months` — show answers made during that period.
- `/answers leaderboard [week|2 weeks|month|2 months|3 months]` — post period progress in-channel; no argument means the last 7 days.
- `/answers add <n>` — manual fallback delta.
- `/answers set-today <n>` — manual fallback daily total.
- `/answers today|week|month|month YYYY-MM|all` — legacy manual totals.
- `/answers help` — show the command reference.

## Deployment notes

The process runs both the Slack Socket Mode connection and an HTTP server. Configure `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `PUBLIC_APP_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PORT`, and optionally `TRACKER_TIMEZONE` in the hosting provider's environment settings. Supabase stores the linked profiles and historical snapshots, so the Render filesystem does not need to be persistent.

- **Render free:** create a Web Service from the GitHub repository, set the build command to `npm install`, start command to `npm start`, health check path to `/healthz`, and use Supabase for persistence. Set `PUBLIC_APP_URL` to the public HTTPS service URL. The free service may sleep when inactive, so Socket Mode may reconnect after idle periods.
- **Railway:** deploy the repository, use `npm start`, add a volume, and set `PUBLIC_APP_URL` to the generated HTTPS domain.
- **Railway:** an alternative usage-based host; configure the same environment variables and keep a single service instance.

The `/healthz` endpoint returns `{ "ok": true }`. Use one app instance unless you move sync state to a shared database.

The main dashboard is available at `PUBLIC_APP_URL/` and starts with a quick-start walkthrough banner. The full tutorial is available at `PUBLIC_APP_URL/tutorial`; share it with ambassadors who need help linking their profile, installing the bookmarklet, syncing counts, or using the period leaderboards.

## Data model and security

`ambassadors` stores the Slack user, profile URL, latest count, sync timestamp, and a hash of the expiring sync token. `brainly_syncs` stores append-only count snapshots used for period calculations. The plaintext token is returned only in the Slack response link and is never stored. The `/api/sync` endpoint accepts only a matching, unexpired token and profile URL. `answer_logs` stores legacy manual deltas. Supabase Row Level Security is enabled; only the server-side service-role key is used by the app.

For accurate period totals, each ambassador should sync near the beginning and end of the period. If there is only one sync in a period, the app displays zero measured progress and explains that another sync is needed. If nobody has synced during a selected period, the leaderboard tells the channel how to start instead of showing an empty or misleading total.

See [SECURITY.md](SECURITY.md) for private vulnerability reporting and operational guidance. This project is released under the [MIT License](LICENSE).
