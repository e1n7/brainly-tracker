# Security Policy

## Supported versions

Security fixes are applied to the latest version on the `main` branch. This is an MVP and does not promise long-term maintenance for older releases.

## Reporting a vulnerability

Please do not open a public issue for a suspected vulnerability. Contact the repository owner privately through GitHub, including:

- A clear description of the issue and its impact.
- Reproduction steps or a proof of concept that does not access real user data.
- Any suggested mitigation.

Allow reasonable time for assessment and remediation before public disclosure. Never include Slack bot tokens, app tokens, database files, or personal data in a report.

## Operational security

Keep `.env` and `brainly.db*` out of version control. Rotate Slack tokens immediately if they are exposed, and use the smallest Slack scopes required by the app. Brainly Tracker intentionally uses manual logging in the MVP; it does not scrape Brainly or bypass anti-bot protections.
