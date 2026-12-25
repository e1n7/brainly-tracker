# Brainly Tracker

Brainly Tracker is a Slack app for Brainly ambassadors. Each ambassador links a public Brainly profile, opens a one-time browser sync page while viewing that profile, and sends the visible answer count to Slack. The app stores historical snapshots so the team can compare answers made during the last 7, 14, 30, 60, or 90 days instead of seeing only a lifetime account total.

The browser helper reads only the visible answer count from the ambassador's own Brainly page. It does not collect passwords, cookies, session tokens, or private credentials. It does not bypass CAPTCHAs, rate limits, or anti-bot controls.

## Features

- `/answers link <url>` saves a Brainly profile and creates a one-time sync link.
- `/answers tutorial` returns the public step-by-step usage guide.
- The sync page provides a **Sync to Slack** bookmarklet for use on the Brainly profile page.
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
- **The ambassador's browser** reads the visible count from Brainly and sends it through a one-time token.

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
- `PUBLIC_APP_URL=https://e1n7.github.io/brainly-tracker`

Supabase supplies the function's `SUPABASE_URL` automatically. The function has JWT verification disabled at the platform layer because it authenticates Slack requests with Slack signatures and browser sync requests with one-time tokens.

Useful endpoints are:

```text
GET  /functions/v1/brainly-tracker/healthz
GET  /functions/v1/brainly-tracker/tutorial
GET  /functions/v1/brainly-tracker/sync?token=...
POST /functions/v1/brainly-tracker/api/sync
POST /functions/v1/brainly-tracker
```

The GitHub Pages site contains the rendered pages in `docs/`. Set `PUBLIC_APP_URL` to the final GitHub Pages URL after enabling Pages. The static `sync.html` page sends counts to the Supabase `/api/sync` endpoint. Tokens are single-use and expire after 30 minutes. The sync endpoint checks the token, linked profile URL, and count format before writing a snapshot.

## Ambassador workflow

1. In Slack, run:

   ```text
   /answers link https://brainly.ph/app/profile/44277290
   ```

2. Open the one-time link returned by Slack.
3. Drag **Sync to Slack** to the browser bookmarks bar.
4. Open the linked Brainly profile in the same browser.
5. Click **Sync to Slack**. The bookmarklet reads the visible answer count and sends only the profile URL and count to the app.
6. Run `/answers week` to see your progress during the last 7 days.
7. Run `/answers leaderboard 2 weeks` to publish team progress during the last 14 days.

If the link expires, run `/answers sync` to create a new one. Each ambassador must sync from their own Brainly profile because the server does not access Brainly accounts directly.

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
