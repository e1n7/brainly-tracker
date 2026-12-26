# Brainly Tracker

Brainly Tracker is a Slack app for Brainly ambassadors. Each ambassador links a public Brainly profile, and a scheduled server-side worker reads the profile's answer count and stores historical snapshots. The team can compare answers made during the last 7, 14, 30, 60, or 90 days instead of seeing only a lifetime account total.

The server-side parser reads only the public profile response. It recognizes Brainly's profile statistics layout, including the `Answers` value shown as `18.9K`, and prefers exact embedded answer data when available. It does not collect passwords, cookies, session tokens, or private credentials, and it does not bypass CAPTCHAs, rate limits, or anti-bot controls.

## Features

- `/answers link <url>` saves a Brainly profile and creates a one-time sync link.
- `/answers tutorial` returns the public step-by-step usage guide.
- A protected automatic-sync endpoint fetches saved public profiles on a schedule.
- `/answers` shows the latest synced Brainly count.
- `/answers sync` creates a fresh 30-minute sync link.
- `/answers week|2 weeks|month|2 months|3 months` shows progress for that period.
- `/answers leaderboard [week|2 weeks|month|2 months|3 months]` posts period progress in-channel.
- Historical sync snapshots are retained for period calculations.
- One-time tokens are hashed in Supabase Postgres and expire after 30 minutes.
- Manual `/answers add <n>` and `/answers set-today <n>` remain available in the legacy Node runtime as a fallback.

## Architecture

The free deployment uses Supabase for the backend and GitHub Pages for the static web pages:

- **Supabase Postgres** stores ambassadors, sync snapshots, and legacy answer logs.
- **Supabase Edge Functions** serve the sync API and Slack slash command.
- **GitHub Pages** serves the rendered dashboard, tutorial, and one-time browser sync page. Supabase's default function domain rewrites HTML responses to plain text, so these static pages avoid that limitation.
- **Slack HTTP slash commands** send signed requests directly to the Edge Function.
- **GitHub Actions** triggers the protected automatic-sync endpoint every six hours.
- **GitHub Actions** also triggers protected reminder messages every six hours, rate-limited to once per day per ambassador.
- **The mobile sync page** lets an ambassador complete Brainly's human check and submit the visible count without a bookmarklet.

The live function is named `brainly-tracker`. Its base URL is:

```text
https://rlyvzozmtnjfnvczojgy.supabase.co/functions/v1/brainly-tracker
```

The deployment does not require Render, a persistent Node server, or a paid hosting plan.

## Requirements

- A Supabase project with the schema used by this repository.
- A Slack app with the `commands` and `chat:write` bot scopes.
- A public HTTPS Supabase Edge Function URL.
- Node.js 20 or newer for local development and tests.

## Local development

```bash
cp .env.example .env
npm install
npm test
npm start
```

The Node runtime in `app.js` is retained for local development and compatibility. The production deployment uses `supabase/functions/brainly-tracker/index.ts`.

Never expose `SUPABASE_SERVICE_ROLE_KEY`, `SLACK_SIGNING_SECRET`, or `SLACK_BOT_TOKEN` in browser code, committed files, or client-side configuration.

## Slack app configuration

1. Open the Slack app **Brainly Tracker** (App ID `A0CV20WBF6W`) in the `brainly.ambassadors` workspace.
2. Under **OAuth & Permissions**, keep the bot scopes `commands` and `chat:write`. Reinstall the app after changing scopes.
3. Under **Slash Commands**, open `/answers` and set its **Request URL** to:

   ```text
   https://rlyvzozmtnjfnvczojgy.supabase.co/functions/v1/brainly-tracker
   ```

4. Save the slash command and use Slack's request tester or `/answers help` to verify the endpoint.
5. Socket Mode is not required for the Supabase deployment. It may be disabled after the HTTP slash command has been verified.
6. Invite the bot to channels where the leaderboard should be posted.

The Edge Function verifies every Slack request with `SLACK_SIGNING_SECRET`, rejects stale timestamps, and uses `SLACK_BOT_TOKEN` only for Slack API responses when needed.

## Supabase Edge Function configuration

Deploy the function from `supabase/functions/brainly-tracker/index.ts` to the project named `brainly-tracker` with ref `rlyvzozmtnjfnvczojgy`.

Set these secrets in the Supabase project settings. Enter the values in the Supabase dashboard or CLI secret manager. Do not place them in chat or commit them to Git:

- `SLACK_SIGNING_SECRET`
- `SLACK_BOT_TOKEN`
- `SUPABASE_SERVICE_ROLE_KEY`
- `AUTO_SYNC_SECRET` — a random value shared with the GitHub Actions repository secret of the same name.
- `PUBLIC_APP_URL=https://e1n7.github.io/brainly-tracker`

Supabase supplies the function's `SUPABASE_URL` automatically. The function has JWT verification disabled at the platform layer because it authenticates Slack requests with Slack signatures and browser sync requests with one-time tokens.

Useful endpoints are:

```text
GET  /functions/v1/brainly-tracker/healthz
GET  /functions/v1/brainly-tracker/tutorial
GET  /functions/v1/brainly-tracker/sync?token=...
POST /functions/v1/brainly-tracker/api/sync
POST /functions/v1/brainly-tracker/api/auto-sync
POST /functions/v1/brainly-tracker/api/reminders
POST /functions/v1/brainly-tracker
```

The GitHub Pages site contains the rendered pages in `docs/`. Set `PUBLIC_APP_URL` to the final GitHub Pages URL after enabling Pages. Automatic sync is performed by the protected `/api/auto-sync` endpoint; it fetches each saved public profile and writes a historical snapshot. The profile parser prefers exact embedded data and falls back to the visible `Answers` statistic, converting compact values such as `18.9K` to `18,900` and marking that result approximate in the endpoint response. Profiles blocked by CAPTCHA or anti-bot controls are recorded with a sync error instead of bypassing the protection.

### Enable automatic syncing

1. In Supabase Edge Function secrets, create `AUTO_SYNC_SECRET` with a long random value.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**.
3. Create a GitHub Actions secret named `AUTO_SYNC_SECRET` with the exact same value. Do not commit it or paste it into Slack.
4. The workflow in `.github/workflows/brainly-auto-sync.yml` runs every six hours and can also be started manually from the **Actions** tab.

## Ambassador workflow

1. In Slack, run:

   ```text
   /answers link https://brainly.ph/app/profile/44277290
   ```

2. The scheduled worker automatically attempts to sync the saved public profile every six hours.
3. If Brainly blocks the server request, the reminder workflow sends a Slack DM when your count is due.
4. Open the mobile sync page, complete any Brainly human check, read the value under **Answers**, and submit it.
5. Run `/answers week` to see your progress during the last 7 days.
6. Run `/answers leaderboard 2 weeks` to publish team progress during the last 14 days.

The server accesses only the public profile URL. It never signs in to Brainly or accesses private account data.

## Commands

- `/answers tutorial` — open the complete browser-sync and leaderboard tutorial.
- `/answers link <profile URL>` — save a public Brainly profile and create a sync link.
- `/answers sync` — create a fresh one-time sync link.
- `/answers` — show the latest lifetime account count from the latest sync.
- `/answers week|2 weeks|month|2 months|3 months` — show progress for that period.
- `/answers leaderboard [week|2 weeks|month|2 months|3 months]` — post period progress in-channel. The default is the last 7 days.
- `/answers help` — show the command reference.

## GitHub Pages setup

1. Open the repository's **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Select the `main` branch and the `/docs` folder, then save.
4. Wait for GitHub to publish the site at `https://e1n7.github.io/brainly-tracker/`.
5. In Supabase Edge Function secrets, update `PUBLIC_APP_URL` to that published URL without a trailing slash.
6. Use the GitHub Pages URLs for the dashboard, tutorial, and browser sync page.

The main dashboard includes a quick-start walkthrough banner. The full tutorial is available at `/tutorial.html`. Slack-generated sync links use `/sync.html?token=...` after `PUBLIC_APP_URL` is updated.

The health check returns `{ "ok": true }`. A sync request without a valid token returns an expired or invalid-link response.

## Data model and security

`ambassadors` stores the Slack user, profile URL, latest count, sync timestamp, and a hash of the expiring sync token. `brainly_syncs` stores append-only count snapshots used for period calculations. `answer_logs` stores legacy manual deltas. Supabase Row Level Security is enabled on all three tables, and only the server-side service-role key accesses them from the Edge Function.

For accurate period totals, each ambassador should sync near the beginning and end of the period. If there is only one sync in a period, the app displays zero measured progress and explains that another sync is needed. If nobody has synced during a selected period, the leaderboard tells the channel how to start.

See [SECURITY.md](SECURITY.md) for private vulnerability reporting and operational guidance. This project is released under the [MIT License](LICENSE).
