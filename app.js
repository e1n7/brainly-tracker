import { App } from '@slack/bolt';
import dotenv from 'dotenv';
import {
  timezone, getTodayRange, getWeekRange, getMonthRange, getCurrentMonthRange,
  getAllTimeRange, getSumForRange, getAllTimeSum, logAnswers, setTodayTotal,
  setProfileUrl, getProfileUrl, getLeaderboardForRange
} from './db.js';

dotenv.config();
if (!process.env.SLACK_BOT_TOKEN || !process.env.SLACK_APP_TOKEN) {
  console.error('Missing SLACK_BOT_TOKEN or SLACK_APP_TOKEN. Copy .env.example to .env and fill in both values.');
  process.exit(1);
}

const app = new App({ token: process.env.SLACK_BOT_TOKEN, appToken: process.env.SLACK_APP_TOKEN, socketMode: true });
const help = '*Brainly Tracker commands*\n`/answers` or `/answers today` — your count today\n`/answers week` — this week\n`/answers month` — this month\n`/answers month YYYY-MM` — a specific month\n`/answers all` — all-time total\n`/answers add <n>` — log answers\n`/answers set-today <n>` — set today\'s total\n`/answers link <url>` — save your Brainly profile\n`/answers leaderboard [today|week|month|month YYYY-MM|all]` — ranked totals\n`/answers help` — show this help';

function rangeFor(scope) {
  if (!scope || scope === 'today') return { ...getTodayRange(), label: 'today' };
  if (scope === 'week') return { ...getWeekRange(), label: 'this week' };
  if (scope === 'month') return { ...getCurrentMonthRange(), label: 'this month' };
  if (/^month \d{4}-(0[1-9]|1[0-2])$/.test(scope)) return { ...getMonthRange(scope.slice(6)), label: scope.slice(6) };
  if (scope === 'all') return { ...getAllTimeRange(), label: 'all time' };
  throw new Error('Unknown range. Use today, week, month, month YYYY-MM, or all.');
}
function cleanUrl(value) { try { const url = new URL(value); if (url.protocol !== 'https:') throw new Error(); return url.toString(); } catch { throw new Error('Use a valid HTTPS profile URL.'); } }
function reply(text) { return { response_type: 'ephemeral', text }; }

app.command('/answers', async ({ command, ack, respond }) => {
  await ack();
  const input = (command.text || '').trim();
  const args = input.split(/\s+/).filter(Boolean);
  const subcommand = args[0]?.toLowerCase() || 'today';
  const userId = command.user_id;
  try {
    if (subcommand === 'help') return respond(reply(help));
    if (subcommand === 'add') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n <= 0) throw new Error('Usage: `/answers add <positive integer>`.');
      logAnswers(userId, n);
      return respond(reply(`Logged *${n}* answer${n === 1 ? '' : 's'} for today.`));
    }
    if (subcommand === 'set-today') {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 0) throw new Error('Usage: `/answers set-today <non-negative integer>`.');
      const result = setTodayTotal(userId, n);
      return respond(reply(`Today’s total is now *${result.total}* (${result.delta >= 0 ? '+' : ''}${result.delta} adjustment).`));
    }
    if (subcommand === 'link') {
      const url = cleanUrl(args[1] || '');
      setProfileUrl(userId, url);
      return respond(reply(`Saved your Brainly profile: ${url}`));
    }
    if (subcommand === 'leaderboard') {
      const scope = args.slice(1).join(' ') || 'today';
      const range = rangeFor(scope);
      const rows = getLeaderboardForRange(range.startIso, range.endIso);
      if (!rows.length) return respond({ response_type: 'in_channel', text: `No answers logged for *${range.label}* yet.` });
      const lines = rows.map((row, index) => `${index + 1}. <@${row.slack_id}> — *${row.total}*${row.profile_url ? ` · <${row.profile_url}|profile>` : ''}`);
      return respond({ response_type: 'in_channel', text: `*Brainly leaderboard · ${range.label}*\n${lines.join('\n')}` });
    }
    const scope = subcommand === 'month' && args[1] ? `month ${args[1]}` : subcommand;
    const range = rangeFor(scope);
    const total = scope === 'all' ? getAllTimeSum(userId) : getSumForRange(userId, range.startIso, range.endIso);
    const profile = getProfileUrl(userId);
    return respond(reply(`You have logged *${total}* answer${total === 1 ? '' : 's'} for *${range.label}*${profile ? ` · <${profile}|profile>` : ''}.`));
  } catch (error) {
    return respond(reply(`Couldn’t process that command: ${error.message}`));
  }
});

app.error(async (error) => console.error('Slack app error:', error));

await app.start();
console.log(`⚡ Brainly Tracker is running in Socket Mode (timezone: ${timezone})`);
