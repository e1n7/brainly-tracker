import express from 'express';
import { App } from '@slack/bolt';
import dotenv from 'dotenv';
import {
  timezone, getTodayRange, getWeekRange, getMonthRange, getCurrentMonthRange,
  getAllTimeRange, getSumForRange, getAllTimeSum, logAnswers, setTodayTotal,
  setProfileUrl, getProfileUrl, getAmbassador, issueSyncToken,
  getAmbassadorBySyncToken, saveBrainlySync,
  getProgressLeaderboard, getProgressForUser
} from './db.js';

dotenv.config();
if (!process.env.SLACK_BOT_TOKEN || !process.env.SLACK_APP_TOKEN) {
  console.error('Missing SLACK_BOT_TOKEN or SLACK_APP_TOKEN. Copy .env.example to .env and fill in both values.');
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
const publicAppUrl = (process.env.PUBLIC_APP_URL || `http://localhost:${port}`).replace(/\/$/, '');
const app = new App({ token: process.env.SLACK_BOT_TOKEN, appToken: process.env.SLACK_APP_TOKEN, socketMode: true });
const help = '*Brainly Tracker commands*\n`/answers link <Brainly profile URL>` — save your profile and get a browser sync link\n`/answers sync` — generate a new browser sync link\n`/answers` — show your latest synced Brainly count\n`/answers week|2 weeks|month|2 months|3 months` — show answers made during that period\n`/answers leaderboard [week|2 weeks|month|2 months|3 months]` — post period progress in-channel\n`/answers add <n>` and `/answers set-today <n>` — legacy manual fallback\n`/answers help` — show this help';

const brainlyHost = (hostname) => /(^|\.)brainly\.(ph|com|co\.uk|in|id|pl|es|pt|ro|ru|tr|de|fr|it|br)$/i.test(hostname);
function cleanBrainlyUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !brainlyHost(url.hostname) || !url.pathname.includes('/profile/')) throw new Error();
    return `${url.origin}${url.pathname}`;
  } catch { throw new Error('Use a public HTTPS Brainly profile URL, for example `https://brainly.ph/app/profile/44277290`.'); }
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])); }
function reply(text) { return { response_type: 'ephemeral', text }; }
function syncUrl(token) { return `${publicAppUrl}/sync?token=${encodeURIComponent(token)}`; }
function issueInstructions(slackId) {
  const { token, expiresAt } = issueSyncToken(slackId);
  return { url: syncUrl(token), expiresAt };
}

// The bookmarklet runs on brainly.ph/brainly.com in the ambassador's own browser.
// It reads only the visible answer count and sends no cookies or credentials.
function syncPage(token, expiresAt) {
  const endpoint = `${publicAppUrl}/api/sync`;
  const bookmarklet = `javascript:(async()=>{const t=${JSON.stringify(token)},u=location.href.split('#')[0],s=document.body.innerText,m=s.match(/\\banswers\\s+([\\d,]+)/i);if(!m){alert('Could not find an answer count on this Brainly profile.');return}const n=Number(m[1].replace(/,/g,''));try{const r=await fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t,profileUrl:u,count:n})});const j=await r.json();alert(j.message||j.error||'Sync complete.')}catch(e){alert('Sync failed. Check the app URL and try again.')}})()`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Brainly Tracker Sync</title><style>body{font:16px system-ui;max-width:700px;margin:40px auto;padding:0 20px;line-height:1.5}a.button{display:inline-block;background:#4a154b;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none}code{background:#f1f1f1;padding:2px 4px}</style></head><body><h1>Sync your Brainly count</h1><p>1. Open your linked Brainly profile in this browser.</p><p>2. Drag this button to your bookmarks bar, then click it while viewing the Brainly profile:</p><p><a class="button" href="${escapeHtml(bookmarklet)}">Sync to Slack</a></p><p>The helper reads only the visible <code>answers</code> count. It does not collect your password, cookies, or other private data.</p><p>This one-time link expires at ${escapeHtml(new Date(expiresAt).toLocaleString())}.</p></body></html>`;
}

const web = express();
web.use(express.json({ limit: '16kb' }));
web.options('/api/sync', (_req, res) => res.set('Access-Control-Allow-Origin', '*').set('Access-Control-Allow-Headers', 'Content-Type').sendStatus(204));
web.get('/healthz', (_req, res) => res.json({ ok: true }));
web.get('/sync', (req, res) => {
  const token = String(req.query.token || '');
  const row = getAmbassadorBySyncToken(token);
  if (!row) return res.status(410).send('This sync link is invalid or expired. Run /answers sync again in Slack.');
  res.type('html').send(syncPage(token, row.sync_token_expires_at));
});
web.post('/api/sync', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const { token, profileUrl, count, name = null } = req.body || {};
  const row = getAmbassadorBySyncToken(token);
  if (!row) return res.status(410).json({ error: 'This sync link is invalid or expired. Run /answers sync again in Slack.' });
  let url;
  try { url = cleanBrainlyUrl(profileUrl); } catch (error) { return res.status(400).json({ error: error.message }); }
  if (url !== row.profile_url) return res.status(400).json({ error: 'This profile does not match the profile linked to your Slack account.' });
  if (!Number.isSafeInteger(count) || count < 0) return res.status(400).json({ error: 'The answer count must be a non-negative integer.' });
  saveBrainlySync(row.slack_id, { url, name: typeof name === 'string' ? name.slice(0, 100) : null, count });
  return res.json({ ok: true, message: `Synced ${count.toLocaleString()} Brainly answers to Slack.` });
});
web.listen(port, () => console.log(`HTTP sync endpoint listening on ${publicAppUrl}`));

function rangeFor(scope) {
  if (!scope || scope === 'today') return { ...getTodayRange(), label: 'today' };
  if (scope === 'week') return { ...getWeekRange(), label: 'this week' };
  if (scope === 'month') return { ...getCurrentMonthRange(), label: 'this month' };
  if (/^month \d{4}-(0[1-9]|1[0-2])$/.test(scope)) return { ...getMonthRange(scope.slice(6)), label: scope.slice(6) };
  if (scope === 'all') return { ...getAllTimeRange(), label: 'all time' };
  throw new Error('Unknown range. Use today, week, month, month YYYY-MM, or all.');
}

function progressPeriod(args) {
  const value = args.join(' ').toLowerCase();
  const periods = {
    week: { days: 7, label: 'the last 7 days' },
    '2 weeks': { days: 14, label: 'the last 14 days' },
    month: { days: 30, label: 'the last 30 days' },
    '2 months': { days: 60, label: 'the last 60 days' },
    '3 months': { days: 90, label: 'the last 90 days' }
  };
  return periods[value] || null;
}

app.command('/answers', async ({ command, ack, respond }) => {
  await ack();
  const input = (command.text || '').trim();
  const args = input.split(/\s+/).filter(Boolean);
  const subcommand = args[0]?.toLowerCase() || 'today';
  const userId = command.user_id;
  try {
    if (subcommand === 'help') return respond(reply(help));
    if (subcommand === 'link') {
      const url = cleanBrainlyUrl(args[1] || '');
      setProfileUrl(userId, url);
      const instructions = issueInstructions(userId);
      return respond(reply(`Saved your Brainly profile. Open <${instructions.url}|your one-time sync link>, drag **Sync to Slack** to your bookmarks bar, then click it while viewing your Brainly profile. The link expires in 30 minutes.\nAfter syncing, use \`/answers\` or \`/answers leaderboard\`.`));
    }
    if (subcommand === 'sync') {
      if (!getProfileUrl(userId)) throw new Error('Link your Brainly profile first: `/answers link https://brainly.ph/app/profile/...`.');
      const instructions = issueInstructions(userId);
      return respond(reply(`Here is your new one-time <${instructions.url}|Brainly sync link>. Open it and follow the instructions; it expires in 30 minutes.`));
    }
    if (subcommand === 'leaderboard') {
      const period = progressPeriod(args.slice(1)) || { days: 7, label: 'the last 7 days' };
      const rows = getProgressLeaderboard(period.days);
      if (!rows.length) return respond({ response_type: 'in_channel', text: `No Brainly ambassador has synced a count during ${period.label} yet. Ask ambassadors to use \/answers link and then \/answers sync.` });
      if (rows.length === 1 && rows[0].slack_id === userId) return respond({ response_type: 'in_channel', text: `You are currently the only ambassador with a Brainly sync during ${period.label}. Ask another ambassador to link and sync their profile so a leaderboard can be compared.` });
      const lines = rows.map((row, index) => `${index + 1}. ${row.brainly_name ? `*${row.brainly_name}*` : `<@${row.slack_id}>`} — *${row.total.toLocaleString()}* answers in period${row.has_baseline ? '' : ' (baseline needed)'}${row.profile_url ? ` · <${row.profile_url}|profile>` : ''}`);
      return respond({ response_type: 'in_channel', text: `*Brainly answer progress leaderboard — ${period.label}*\n${lines.join('\n')}\n_Sync at the beginning and end of a period for the most accurate progress._` });
    }
    if (subcommand === 'add') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n <= 0) throw new Error('Usage: `/answers add <positive integer>`.');
      logAnswers(userId, n);
      return respond(reply(`Logged *${n}* manual answer${n === 1 ? '' : 's'} as a fallback. Use /answers sync for the browser sync.`));
    }
    if (subcommand === 'set-today') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 0) throw new Error('Usage: `/answers set-today <non-negative integer>`.');
      const result = setTodayTotal(userId, n);
      return respond(reply(`Today’s manual fallback total is now *${result.total}*.`));
    }
    const period = progressPeriod(args);
    if (period) {
      const progress = getProgressForUser(userId, period.days);
      if (!progress) return respond(reply(`You have no Brainly sync during ${period.label}. Use \/answers sync, then click the bookmarklet on your Brainly profile.`));
      const baselineNote = progress.has_baseline ? '' : ' This is your first sync in the period; sync again later to measure your actual progress.';
      return respond(reply(`You made *${progress.total.toLocaleString()}* Brainly answers in ${period.label}. Current account count: *${progress.current_count.toLocaleString()}*.${baselineNote}`));
    }
    const ambassador = getAmbassador(userId);
    if (ambassador?.brainly_count !== null && ambassador?.brainly_count !== undefined) {
      return respond(reply(`Your synced Brainly count is *${ambassador.brainly_count.toLocaleString()}* answers${ambassador.synced_at ? ` · synced ${new Date(ambassador.synced_at).toLocaleString()}` : ''}.`));
    }
    const scope = subcommand === 'month' && args[1] ? `month ${args[1]}` : subcommand;
    const range = rangeFor(scope);
    const total = scope === 'all' ? getAllTimeSum(userId) : getSumForRange(userId, range.startIso, range.endIso);
    return respond(reply(`No synced Brainly count yet. Manual fallback total for *${range.label}*: *${total}*. Use \`/answers sync\` after linking your profile.`));
  } catch (error) {
    return respond(reply(`Couldn’t process that command: ${error.message}`));
  }
});

app.error(async (error) => console.error('Slack app error:', error));
await app.start();
console.log(`⚡ Brainly Tracker is running in Socket Mode (timezone: ${timezone})`);
