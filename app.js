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
const help = `*Brainly Tracker commands*\n\`/answers tutorial\` — open the usage guide\n\`/answers link <Brainly profile URL>\` — save your profile and get a browser sync link\n\`/answers sync\` — generate a new browser sync link\n\`/answers\` — show your latest synced Brainly count\n\`/answers week|2 weeks|month|2 months|3 months\` — show answers made during that period\n\`/answers leaderboard [week|2 weeks|month|2 months|3 months]\` — post period progress in-channel\n\`/answers add <n>\` and \`/answers set-today <n>\` — legacy manual fallback\n\`/answers help\` — show this help\nTutorial: ${publicAppUrl}/tutorial`;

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
async function issueInstructions(slackId) {
  const { token, expiresAt } = await issueSyncToken(slackId);
  return { url: syncUrl(token), expiresAt };
}

// The bookmarklet runs on brainly.ph/brainly.com in the ambassador's own browser.
// It reads only the visible answer count and sends no cookies or credentials.
function syncPage(token, expiresAt) {
  const endpoint = `${publicAppUrl}/api/sync`;
  const bookmarklet = `javascript:(async()=>{const t=${JSON.stringify(token)},u=location.href.split('#')[0],s=document.body.innerText,m=s.match(/\\banswers\\s+([\\d,]+)/i);if(!m){alert('Could not find an answer count on this Brainly profile.');return}const n=Number(m[1].replace(/,/g,''));try{const r=await fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:t,profileUrl:u,count:n})});const j=await r.json();alert(j.message||j.error||'Sync complete.')}catch(e){alert('Sync failed. Check the app URL and try again.')}})()`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Brainly Tracker Sync</title><style>body{font:16px system-ui;max-width:700px;margin:40px auto;padding:0 20px;line-height:1.5}a.button{display:inline-block;background:#4a154b;color:#fff;padding:12px 18px;border-radius:6px;text-decoration:none}code{background:#f1f1f1;padding:2px 4px}</style></head><body><h1>Sync your Brainly count</h1><p>1. Open your linked Brainly profile in this browser.</p><p>2. Drag this button to your bookmarks bar, then click it while viewing the Brainly profile:</p><p><a class="button" href="${escapeHtml(bookmarklet)}">Sync to Slack</a></p><p>The helper reads only the visible <code>answers</code> count. It does not collect your password, cookies, or other private data.</p><p>This one-time link expires at ${escapeHtml(new Date(expiresAt).toLocaleString())}.</p><p><a href="/tutorial">Read the complete tutorial</a></p></body></html>`;
}

function tutorialPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Brainly Tracker Tutorial</title><style>
  :root{color-scheme:light;--purple:#4a154b;--ink:#24292f;--muted:#59636e;--line:#e5e7eb;--bg:#faf9fb}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.65 system-ui,-apple-system,Segoe UI,sans-serif}main{max-width:850px;margin:0 auto;padding:48px 22px 72px}header{background:linear-gradient(135deg,#4a154b,#7b3f7d);color:#fff;border-radius:18px;padding:34px 30px;margin-bottom:28px;box-shadow:0 10px 30px #4a154b22}h1{font-size:clamp(30px,5vw,48px);line-height:1.1;margin:0 0 10px}h2{color:var(--purple);margin-top:34px;line-height:1.2}h3{margin-bottom:6px}.intro{font-size:18px;opacity:.94;margin:0}.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:20px 22px;margin:16px 0;box-shadow:0 3px 12px #00000008}ol{padding-left:26px}li{margin:8px 0}code{background:#f1f2f4;border-radius:5px;padding:3px 6px;color:#3c1640}pre{background:#211827;color:#fff;border-radius:9px;padding:15px 17px;overflow:auto}a{color:var(--purple);font-weight:650}.note{border-left:4px solid #d59ad8;background:#fff4ff;padding:12px 15px;border-radius:5px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.small{color:var(--muted);font-size:14px}footer{color:var(--muted);margin-top:35px}</style></head><body><main>
  <header><h1>Brainly Tracker Tutorial</h1><p class="intro">Link your Brainly profile, sync your visible answer count, and compare answers made over time with your Slack ambassador team.</p></header>
  <section class="card"><h2>What this app measures</h2><p>Brainly shows a cumulative answer count on your profile. Brainly Tracker saves that count as a timestamped snapshot. By comparing snapshots, it calculates how many answers you made during the last 7, 14, 30, 60, or 90 days.</p><p class="note"><strong>Important:</strong> Sync near the beginning and end of a tracking period. One snapshot establishes a baseline; a later snapshot is needed to measure your actual increase.</p></section>
  <h2>Step 1: Link your Brainly profile</h2><div class="card"><p>In Slack, run the command below with your public Brainly profile URL:</p><pre>/answers link https://brainly.ph/app/profile/44277290</pre><p>The app saves the profile URL and sends you a one-time browser sync link. It does not ask for your Brainly password.</p></div>
  <h2>Step 2: Sync your visible count</h2><div class="card"><ol><li>Open the one-time sync link from Slack.</li><li>Drag the <strong>Sync to Slack</strong> button to your browser bookmarks bar.</li><li>Open the linked Brainly profile in the same browser.</li><li>Click the <strong>Sync to Slack</strong> bookmarklet while the profile page is visible.</li><li>Wait for the confirmation message.</li></ol><p>The helper sends only the public profile URL and visible answer count. It does not send cookies, passwords, or session credentials.</p><p>If the link expires, run <code>/answers sync</code> to get a new one.</p></div>
  <h2>Step 3: Check your progress</h2><div class="grid"><div class="card"><h3><code>/answers</code></h3><p>Shows your latest cumulative Brainly account count.</p></div><div class="card"><h3><code>/answers week</code></h3><p>Shows answers made during the last 7 days.</p></div><div class="card"><h3><code>/answers 2 weeks</code></h3><p>Shows answers made during the last 14 days.</p></div><div class="card"><h3><code>/answers month</code></h3><p>Shows answers made during the last 30 days.</p></div><div class="card"><h3><code>/answers 2 months</code></h3><p>Shows answers made during the last 60 days.</p></div><div class="card"><h3><code>/answers 3 months</code></h3><p>Shows answers made during the last 90 days.</p></div></div>
  <h2>Step 4: View the team leaderboard</h2><div class="card"><p>Use one of these commands in a Slack channel:</p><pre>/answers leaderboard
/answers leaderboard week
/answers leaderboard 2 weeks
/answers leaderboard month
/answers leaderboard 2 months
/answers leaderboard 3 months</pre><p>The leaderboard shows period progress, not lifetime totals. If nobody has synced during that period, Slack will explain how to start. If you are the only ambassador with data, invite another ambassador to link and sync.</p></div>
  <h2>Recommended team routine</h2><div class="card"><ol><li>At the start of each campaign or month, everyone syncs once.</li><li>Ambassadors sync again at the end of the week, month, or campaign.</li><li>Use the matching leaderboard command to compare progress.</li><li>Keep syncing regularly so the historical progress remains accurate.</li></ol></div>
  <h2>Troubleshooting</h2><div class="card"><ul><li><strong>Link expired:</strong> run <code>/answers sync</code>.</li><li><strong>Profile mismatch:</strong> open the exact profile that was linked in Slack.</li><li><strong>Count not found:</strong> make sure the profile page is fully loaded and the answer count is visible.</li><li><strong>No leaderboard data:</strong> each ambassador must sync during the selected period.</li></ul></div>
  <footer>Brainly Tracker · <a href="/">Dashboard</a> · Use <code>/answers help</code> in Slack for the command list.</footer>
  </main></body></html>`;
}

function dashboardPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Brainly Tracker Dashboard</title><style>
  :root{--purple:#4a154b;--ink:#24292f;--muted:#66707a;--line:#e5e7eb;--bg:#faf9fb}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif}main{max-width:980px;margin:auto;padding:34px 22px 64px}.top{display:flex;justify-content:space-between;align-items:center;gap:20px;margin-bottom:28px}.brand{font-weight:800;color:var(--purple);font-size:22px}.top a{color:var(--purple);font-weight:650}.hero{background:linear-gradient(135deg,#4a154b,#813f83);color:white;border-radius:20px;padding:32px;box-shadow:0 12px 35px #4a154b2b}.hero h1{font-size:clamp(30px,5vw,52px);line-height:1.08;margin:0 0 10px}.hero p{font-size:18px;max-width:680px;margin:0 0 20px;opacity:.95}.button{display:inline-block;background:white;color:var(--purple);padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:750}.banner{margin-top:20px;background:#fff9df;border:1px solid #f0d77a;color:#503f08;border-radius:12px;padding:18px 20px}.banner strong{display:block;font-size:18px;margin-bottom:5px}.banner ol{margin:8px 0 0;padding-left:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:15px;margin-top:25px}.card{background:white;border:1px solid var(--line);border-radius:12px;padding:20px;box-shadow:0 3px 12px #00000008}.card h2{color:var(--purple);font-size:19px;margin:0 0 8px}.card p{margin:0;color:var(--muted)}code{background:#f1f2f4;border-radius:5px;padding:3px 6px;color:#3c1640}pre{background:#211827;color:white;border-radius:8px;padding:14px;overflow:auto;margin:10px 0 0}footer{margin-top:32px;color:var(--muted)}footer a{color:var(--purple);font-weight:650}</style></head><body><main>
  <div class="top"><div class="brand">Brainly Tracker</div><a href="/tutorial">Full tutorial →</a></div>
  <section class="hero"><h1>Track Brainly answers with your Slack team.</h1><p>Sync the visible count from each ambassador’s public Brainly profile and compare answers made over 7, 14, 30, 60, or 90 days.</p><a class="button" href="/tutorial">Open the full tutorial</a><div class="banner"><strong>Quick start: four steps</strong><ol><li>In Slack, run <code>/answers link &lt;your Brainly profile URL&gt;</code>.</li><li>Open the one-time sync link Slack gives you.</li><li>Drag <strong>Sync to Slack</strong> to your bookmarks bar and click it on your Brainly profile.</li><li>Use <code>/answers week</code> or <code>/answers leaderboard</code> in Slack.</li></ol></div></section>
  <section class="grid"><div class="card"><h2>1. Link your profile</h2><p>Save your public Brainly profile and receive a secure one-time sync link.</p><pre>/answers link https://brainly.ph/app/profile/44277290</pre></div><div class="card"><h2>2. Sync your count</h2><p>The browser helper reads only the visible answer count. It never asks for passwords or cookies.</p><p style="margin-top:10px"><code>/answers sync</code> creates another link when needed.</p></div><div class="card"><h2>3. Measure progress</h2><p>Use <code>/answers week</code>, <code>/answers 2 weeks</code>, <code>/answers month</code>, <code>/answers 2 months</code>, or <code>/answers 3 months</code>.</p></div><div class="card"><h2>4. Compare the team</h2><p><code>/answers leaderboard</code> shows period progress. Ask each ambassador to sync at the beginning and end of the period.</p></div></section>
  <footer>Need more detail? <a href="/tutorial">Read the complete walkthrough</a>. In Slack, use <code>/answers help</code>.</footer>
  </main></body></html>`;
}

const web = express();
web.use(express.json({ limit: '16kb' }));
web.options('/api/sync', (_req, res) => res.set('Access-Control-Allow-Origin', '*').set('Access-Control-Allow-Headers', 'Content-Type').sendStatus(204));
web.get('/', (_req, res) => res.type('html').send(dashboardPage()));
web.get('/healthz', (_req, res) => res.json({ ok: true }));
web.get('/tutorial', (_req, res) => res.type('html').send(tutorialPage()));
web.get('/sync', async (req, res) => {
  const token = String(req.query.token || '');
  const row = await getAmbassadorBySyncToken(token);
  if (!row) return res.status(410).send('This sync link is invalid or expired. Run /answers sync again in Slack.');
  res.type('html').send(syncPage(token, row.sync_token_expires_at));
});
web.post('/api/sync', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const { token, profileUrl, count, name = null } = req.body || {};
  const row = await getAmbassadorBySyncToken(token);
  if (!row) return res.status(410).json({ error: 'This sync link is invalid or expired. Run /answers sync again in Slack.' });
  let url;
  try { url = cleanBrainlyUrl(profileUrl); } catch (error) { return res.status(400).json({ error: error.message }); }
  if (url !== row.profile_url) return res.status(400).json({ error: 'This profile does not match the profile linked to your Slack account.' });
  if (!Number.isSafeInteger(count) || count < 0) return res.status(400).json({ error: 'The answer count must be a non-negative integer.' });
  await saveBrainlySync(row.slack_id, { url, name: typeof name === 'string' ? name.slice(0, 100) : null, count });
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
    if (subcommand === 'tutorial') return respond(reply(`Open the Brainly Tracker tutorial: ${publicAppUrl}/tutorial`));
    if (subcommand === 'link') {
      const url = cleanBrainlyUrl(args[1] || '');
      await setProfileUrl(userId, url);
      const instructions = await issueInstructions(userId);
      return respond(reply(`Saved your Brainly profile. Open <${instructions.url}|your one-time sync link>, drag **Sync to Slack** to your bookmarks bar, then click it while viewing your Brainly profile. The link expires in 30 minutes.\nAfter syncing, use \`/answers\` or \`/answers leaderboard\`.`));
    }
    if (subcommand === 'sync') {
      if (!await getProfileUrl(userId)) throw new Error('Link your Brainly profile first: `/answers link https://brainly.ph/app/profile/...`.');
      const instructions = await issueInstructions(userId);
      return respond(reply(`Here is your new one-time <${instructions.url}|Brainly sync link>. Open it and follow the instructions; it expires in 30 minutes.`));
    }
    if (subcommand === 'leaderboard') {
      const period = progressPeriod(args.slice(1)) || { days: 7, label: 'the last 7 days' };
      const rows = await getProgressLeaderboard(period.days);
      if (!rows.length) return respond({ response_type: 'in_channel', text: `No Brainly ambassador has synced a count during ${period.label} yet. Ask ambassadors to use \/answers link and then \/answers sync.` });
      if (rows.length === 1 && rows[0].slack_id === userId) return respond({ response_type: 'in_channel', text: `You are currently the only ambassador with a Brainly sync during ${period.label}. Ask another ambassador to link and sync their profile so a leaderboard can be compared.` });
      const lines = rows.map((row, index) => `${index + 1}. ${row.brainly_name ? `*${row.brainly_name}*` : `<@${row.slack_id}>`} — *${row.total.toLocaleString()}* answers in period${row.has_baseline ? '' : ' (baseline needed)'}${row.profile_url ? ` · <${row.profile_url}|profile>` : ''}`);
      return respond({ response_type: 'in_channel', text: `*Brainly answer progress leaderboard — ${period.label}*\n${lines.join('\n')}\n_Sync at the beginning and end of a period for the most accurate progress._` });
    }
    if (subcommand === 'add') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n <= 0) throw new Error('Usage: `/answers add <positive integer>`.');
      await logAnswers(userId, n);
      return respond(reply(`Logged *${n}* manual answer${n === 1 ? '' : 's'} as a fallback. Use /answers sync for the browser sync.`));
    }
    if (subcommand === 'set-today') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 0) throw new Error('Usage: `/answers set-today <non-negative integer>`.');
      const result = await setTodayTotal(userId, n);
      return respond(reply(`Today’s manual fallback total is now *${result.total}*.`));
    }
    const period = progressPeriod(args);
    if (period) {
      const progress = await getProgressForUser(userId, period.days);
      if (!progress) return respond(reply(`You have no Brainly sync during ${period.label}. Use \/answers sync, then click the bookmarklet on your Brainly profile.`));
      const baselineNote = progress.has_baseline ? '' : ' This is your first sync in the period; sync again later to measure your actual progress.';
      return respond(reply(`You made *${progress.total.toLocaleString()}* Brainly answers in ${period.label}. Current account count: *${progress.current_count.toLocaleString()}*.${baselineNote}`));
    }
    const ambassador = await getAmbassador(userId);
    if (ambassador?.brainly_count !== null && ambassador?.brainly_count !== undefined) {
      return respond(reply(`Your synced Brainly count is *${ambassador.brainly_count.toLocaleString()}* answers${ambassador.synced_at ? ` · synced ${new Date(ambassador.synced_at).toLocaleString()}` : ''}.`));
    }
    const scope = subcommand === 'month' && args[1] ? `month ${args[1]}` : subcommand;
    const range = rangeFor(scope);
    const total = scope === 'all' ? await getAllTimeSum(userId) : await getSumForRange(userId, range.startIso, range.endIso);
    return respond(reply(`No synced Brainly count yet. Manual fallback total for *${range.label}*: *${total}*. Use \`/answers sync\` after linking your profile.`));
  } catch (error) {
    return respond(reply(`Couldn’t process that command: ${error.message}`));
  }
});

app.error(async (error) => console.error('Slack app error:', error));
await app.start();
console.log(`⚡ Brainly Tracker is running in Socket Mode (timezone: ${timezone})`);
