# Security Policy

## Supported versions

Security fixes are applied to the latest version on the `main` branch. This is an MVP and does not promise long-term maintenance for older releases.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Contact the repository owner privately through GitHub, including:

- A clear description of the issue and its impact.
- Reproduction steps or a proof of concept that does not access real user data.
- Any suggested mitigation.

Allow reasonable time for assessment and remediation before public disclosure. Never include Slack bot tokens, signing secrets, app tokens, database keys, or personal data in a report.

## Secret handling

Keep `.env`, service-role keys, Slack tokens, signing secrets, and database files out of version control. Store production secrets in Supabase Edge Function secrets. The Supabase service-role key must remain server-only and must never be placed in browser code, a public repository, a Slack message, or a bookmarklet.

Rotate `SLACK_SIGNING_SECRET` and `SLACK_BOT_TOKEN` immediately if they are exposed. Reinstall the Slack app after changing bot scopes or tokens. Use only the `commands` and `chat:write` scopes required by the app.

## Request and sync security

The Edge Function verifies Slack slash-command requests with the Slack signing secret, the request timestamp, and an HMAC signature. Requests older than five minutes are rejected.

Browser sync uses a cryptographically random, one-time token. Only its SHA-256 hash is stored in Supabase. Tokens expire after 30 minutes and are cleared after a successful sync. The sync API also checks the linked profile URL and accepts only a non-negative integer answer count.

The browser helper reads the visible answer count from the ambassador's own public Brainly page. It does not request or store Brainly passwords, cookies, session tokens, or private credentials. It does not scrape behind a login or bypass CAPTCHAs, rate limits, or anti-bot controls.

## Database and deployment

Supabase Row Level Security is enabled on the application tables. Client browsers do not query the tables directly. The Edge Function uses the service-role key for controlled server-side writes and reads.

The supported production deployment is the Supabase Edge Function in `supabase/functions/brainly-tracker`. Do not run the old Node Socket Mode process as a second production instance unless its environment and request routing are reviewed first. Duplicate instances can produce duplicate responses or inconsistent operational behavior.
