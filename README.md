# Brainly Tracker

Brainly Tracker is a Slack app for Brainly ambassadors. Each ambassador links a public Brainly profile, and a scheduled GitHub Actions Playwright worker opens the profile, clicks “Load more” when available, reads the account answer total, and stores dated answer activity. The team can compare answers made during the last 7, 14, 30, 60, or 90 days instead of seeing only a lifetime account total.

The server-side parser reads only the public profile response. It recognizes Brainly's profile statistics layout, including the `Answers` value shown as `18.9K`, and prefers exact embedded answer data when available. It does not collect passwords, cookies, session tokens, or private credentials, and it does not bypass CAPTCHAs, rate limits, or anti-bot controls.

## Features

- `/answers link <url>` saves a public Brainly profile for automatic parsing.
- `/answers tutorial` returns the public step-by-step usage guide.
- A protected automatic-sync endpoint fetches saved public profiles on a schedule.
- `/answers` shows the latest synced Brainly count.
- `/answers sync` confirms that the saved profile is queued for the next automatic browser sync.
- `/answers week|2 weeks|month|2 months|3 months` shows progress for that period.
- `/answers leaderboard [week|2 weeks|month|2 months|3 months]` posts period progress in-channel.
- Dated records in `brainly_activities` power period calculations and leaderboards.
- A one-time token bookmarklet lets an ambassador push the visible count and dated activity from their own signed-in browser when the worker is blocked. It carries no service-role key and can only update that ambassador's own linked row.

## Architecture

The free deployment uses Supabase for the backend and GitHub Pages for the static web pages:

- **Supabase Postgres** stores ambassadors, dated Brainly activities, compatibility snapshots, and legacy answer logs.
- **Supabase Edge Functions** serve the sync API and Slack slash command.
- **GitHub Pages** serves the rendered dashboard, tutorial, and one-time browser sync page. Supabase's default function domain rewrites HTML responses to plain text, so these static pages avoid that limitation.
- **Slack HTTP slash commands** send signed requests directly to the Edge Function.
- **GitHub Actions** installs Chromium and runs `scripts/brainly-playwright-sync.mjs` every six hours with the Supabase service-role secret.
- **GitHub Actions** also triggers protected reminder messages every six hours, rate-limited to once per day per ambassador.
- **The sync page** shows the latest Supabase status and, with a valid one-time token, offers the bookmarklet that pushes the visible count and dated activity back to Supabase.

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
POST /functions/v1/brainly-tracker/api/auto-sync
POST /functions/v1/brainly-tracker/api/reminders
POST /functions/v1/brainly-tracker
```

The GitHub Pages site contains the rendered pages in `docs/`. Set `PUBLIC_APP_URL` to the final GitHub Pages URL after enabling Pages. The Playwright worker prefers exact embedded data and falls back to the visible `Answers` statistic, converting compact values such as `18.9K` to `18,900` and marking that result approximate. It also parses public dated activity after expanding “Load more” controls. Profiles blocked by CAPTCHA or anti-bot controls are recorded with a sync error instead of bypassing the protection.

### Deploy the Edge Function (GitHub Actions)

The workflow in `.github/workflows/deploy-edge-function.yml` deploys `supabase/functions/brainly-tracker/index.ts` exactly as committed, so the live function always matches the repo. It is manual-trigger only (Actions tab → **Deploy Edge Function** → Run workflow) and keeps JWT verification off (`--no-verify-jwt`), matching the Slack-signature auth described above.

One-time setup:

1. Create a personal access token at <https://supabase.com/dashboard/account/tokens>. Never commit it or paste it into chat.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**, name it `SUPABASE_ACCESS_TOKEN`, and paste the token.
3. Run the workflow once from the Actions tab. It deploys the function and then checks `/healthz`; a failed run leaves the previous live version untouched.

### Enable automatic syncing

1. In Supabase Edge Function secrets, create `AUTO_SYNC_SECRET` with a long random value.
2. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**.
3. Create `AUTO_SYNC_SECRET` with the exact same value, and create `SUPABASE_SERVICE_ROLE_KEY` with the project service-role key. Do not commit either value or paste them into Slack.
4. The workflow in `.github/workflows/brainly-auto-sync.yml` runs every six hours, installs Chromium, parses profiles and activities, then sends reminders. It can also be started manually from the **Actions** tab.

### Self-hosted runner option (recommended if GitHub runners get blocked)

GitHub's datacenter IPs are often challenged by Cloudflare, while a normal home/office connection usually passes. The workflow in `.github/workflows/brainly-auto-sync-self-hosted.yml` runs the same worker on your own machine:

1. In the repo, open **Settings → Actions → Runners → New self-hosted runner** and follow GitHub's Linux setup. Register the runner with the label `brainly-tracker` and keep it online whenever you want syncs to run. That workflow is pinned to commit `f614e13` and also runs every six hours while the runner is online.
2. The scheduled GitHub-hosted workflow stays enabled as a fallback. Activity rows are deduplicated by `(slack_id, activity_key)`, so both runners syncing is safe.
3. Blocked runs save a screenshot to `/tmp/brainly-failed-<slack_id>.png`, uploaded as the `brainly-failure-screenshots` workflow artifact (7-day retention) so you can see exactly what Brainly served.

### Manual count update (SQL fallback)

Phone, PC, and Slack all read the same Supabase row, so one update fixes every device. If Cloudflare keeps blocking the runners, prefer the bookmarklet flow above. As a last resort, update the count directly in the Supabase SQL editor:

```sql
-- Replace 18861 with the exact count shown on your Brainly profile
-- (the "answers 18,861" tab on your profile page), and set your Slack ID.
UPDATE public.ambassadors
SET brainly_count = 18861,
    synced_at = now(),
    sync_error = NULL,
    updated_at = now()
WHERE slack_id = 'U0APP2HHS9G';

-- Optional history row, matching what saveSync() writes:
INSERT INTO public.brainly_syncs (slack_id, profile_url, brainly_name, brainly_count, synced_at)
SELECT slack_id, profile_url, brainly_name, brainly_count, now()
FROM public.ambassadors
WHERE slack_id = 'U0APP2HHS9G';
```

Note: this updates the lifetime total only. Period leaderboards (`/answers week`, etc.) count dated rows in `brainly_activities`, which the browser worker or the bookmarklet fills from the public feed.

## Ambassador workflow

1. In Slack, run:

   ```text
   /answers link https://brainly.ph/app/profile/44277290
   ```

2. The scheduled worker automatically attempts to sync the saved public profile every six hours.
3. The worker clicks “Load more” and records public dated activity when Brainly allows access.
4. If Brainly blocks the browser with a human-verification challenge, the worker records the error and does not bypass it; the reminder workflow may notify the ambassador.
5. If Brainly blocks the worker, run `/answers sync` in Slack, drag the bookmarklet to your bookmarks bar, and click it on your loaded Brainly profile to push the count and dated answers to Supabase.
6. Run `/answers week` to see your parsed activity during the last 7 days.
7. Run `/answers leaderboard 2 weeks` to publish team progress during the last 14 days.

The server accesses only the public profile URL. It never signs in to Brainly or accesses private account data.

## Commands

- `/answers tutorial` — open the complete automatic-sync and leaderboard tutorial.
- `/answers link <profile URL>` — save a public Brainly profile for automatic parsing.
- `/answers sync` — get a one-time link with the bookmarklet that pushes the visible count and dated answers to Supabase from your own browser.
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
6. Use the GitHub Pages URLs for the dashboard, tutorial, and automatic sync status page.

The main dashboard includes a quick-start walkthrough banner. The full tutorial is available at `/tutorial.html`; `/sync.html` explains the worker and the token bookmarklet fallback.

The health check returns `{ "ok": true }`. A bookmarklet sync request without a valid one-time token returns an expired or invalid-link response and changes nothing.

## Data model and security

`ambassadors` stores the Slack user, profile URL, latest count, sync timestamp, and compatibility token fields. `brainly_activities` stores deduplicated public dated answer activity and powers period calculations. `brainly_syncs` and `answer_logs` remain for compatibility with older deployments. Supabase Row Level Security is enabled on these tables, and only the server-side service-role key accesses them from the Edge Function.

Period totals count dated activity records parsed from the public profile during the selected period. The worker may not capture all activity when Brainly blocks access, omits older cards, or a “Load more” control remains unavailable; the app reports no activity rather than inventing a count. The bookmarklet only sends what is visible on the loaded profile page, and the server re-validates the token, profile URL, and count before writing.

See [SECURITY.md](SECURITY.md) for private vulnerability reporting and operational guidance. This project is released under the [MIT License](LICENSE).
