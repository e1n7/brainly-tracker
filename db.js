import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Add both values to the deployment environment.');
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});
export const timezone = process.env.TRACKER_TIMEZONE || 'UTC';
const isoNow = () => new Date().toISOString();
const checked = (result) => {
  if (result.error) throw result.error;
  return result.data;
};

if (!['UTC', 'Asia/Manila'].includes(timezone)) {
  console.warn(`TRACKER_TIMEZONE=${timezone} is accepted as an IANA timezone; verify it is supported by Node.`);
}

const partsFor = (date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
};
const zonedDate = (year, month, day, hour = 0, minute = 0, second = 0) => {
  let guess = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  for (let i = 0; i < 3; i += 1) {
    const actual = partsFor(guess);
    const desired = Date.UTC(year, month - 1, day, hour, minute, second);
    const observed = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    guess = new Date(guess.getTime() + desired - observed);
  }
  return guess;
};
const startOfDay = (date = new Date()) => { const p = partsFor(date); return zonedDate(p.year, p.month, p.day); };
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);
const dateKey = (date) => { const p = partsFor(date); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; };

export const getTodayRange = (date = new Date()) => {
  const start = startOfDay(date);
  return { startIso: start.toISOString(), endIso: addDays(start, 1).toISOString() };
};
export const getWeekRange = (date = new Date()) => {
  const start = startOfDay(date);
  const weekday = new Date(`${dateKey(start)}T00:00:00Z`).getUTCDay();
  const monday = addDays(start, -(weekday + 6) % 7);
  return { startIso: monday.toISOString(), endIso: addDays(monday, 7).toISOString() };
};
export const getMonthRange = (yearMonth, date = new Date()) => {
  const value = yearMonth || (() => { const p = partsFor(date); return `${p.year}-${String(p.month).padStart(2, '0')}`; })();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new Error('Month must use YYYY-MM format.');
  const [year, month] = value.split('-').map(Number);
  const start = zonedDate(year, month, 1);
  const next = month === 12 ? zonedDate(year + 1, 1, 1) : zonedDate(year, month + 1, 1);
  return { startIso: start.toISOString(), endIso: next.toISOString(), label: value };
};
export const getCurrentMonthRange = (date = new Date()) => getMonthRange(null, date);
export const getAllTimeRange = () => ({ startIso: '0000-01-01T00:00:00.000Z', endIso: '9999-12-31T23:59:59.999Z' });

export async function setProfileUrl(slackId, url) {
  checked(await supabase.from('ambassadors').upsert({ slack_id: slackId, profile_url: url, updated_at: isoNow() }));
}
export async function getProfileUrl(slackId) {
  const data = checked(await supabase.from('ambassadors').select('profile_url').eq('slack_id', slackId).maybeSingle());
  return data?.profile_url || null;
}
export async function getAmbassador(slackId) {
  return checked(await supabase.from('ambassadors').select('*').eq('slack_id', slackId).maybeSingle());
}
export async function issueSyncToken(slackId, expiresInMinutes = 30) {
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60000).toISOString();
  checked(await supabase.from('ambassadors').update({ sync_token_hash: hash, sync_token_expires_at: expiresAt, updated_at: isoNow() }).eq('slack_id', slackId));
  return { token, expiresAt };
}
export async function getAmbassadorBySyncToken(token) {
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const row = checked(await supabase.from('ambassadors').select('*').eq('sync_token_hash', hash).maybeSingle());
  return row && row.sync_token_expires_at && Date.parse(row.sync_token_expires_at) > Date.now() ? row : null;
}
export async function clearSyncToken(slackId) {
  checked(await supabase.from('ambassadors').update({ sync_token_hash: null, sync_token_expires_at: null }).eq('slack_id', slackId));
}
export async function saveBrainlySync(slackId, { url, name, count, syncedAt = isoNow() }) {
  const values = { profile_url: url, brainly_name: name || null, brainly_count: count, synced_at: syncedAt, sync_error: null, sync_token_hash: null, sync_token_expires_at: null, updated_at: isoNow() };
  checked(await supabase.from('ambassadors').update(values).eq('slack_id', slackId));
  checked(await supabase.from('brainly_syncs').insert({ slack_id: slackId, profile_url: url, brainly_name: name || null, brainly_count: count, synced_at: syncedAt }));
}
export async function getSyncedLeaderboard(limit = 15) {
  return checked(await supabase.from('ambassadors').select('slack_id, profile_url, brainly_name, brainly_count, synced_at').not('brainly_count', 'is', null).order('brainly_count', { ascending: false }).order('slack_id').limit(limit));
}

async function progressRows(days, now = new Date()) {
  if (!Number.isInteger(days) || days <= 0) throw new Error('Progress period must be a positive number of days.');
  const endIso = now.toISOString();
  const startIso = new Date(now.getTime() - days * 86400000).toISOString();
  const snapshots = checked(await supabase.from('brainly_syncs').select('*').lt('synced_at', endIso).order('slack_id').order('synced_at').order('id').limit(10000));
  const byUser = new Map();
  for (const snapshot of snapshots) {
    if (!byUser.has(snapshot.slack_id)) byUser.set(snapshot.slack_id, []);
    byUser.get(snapshot.slack_id).push(snapshot);
  }
  return [...byUser.values()].flatMap((history) => {
    const current = history.filter((snapshot) => snapshot.synced_at >= startIso && snapshot.synced_at < endIso);
    if (!current.length) return [];
    const baseline = [...history].reverse().find((snapshot) => snapshot.synced_at < startIso);
    const latest = current[current.length - 1];
    const first = baseline || current[0];
    return [{ slack_id: latest.slack_id, profile_url: latest.profile_url, brainly_name: latest.brainly_name, total: Math.max(0, latest.brainly_count - first.brainly_count), current_count: latest.brainly_count, sync_count: current.length, has_baseline: Boolean(baseline) }];
  }).sort((a, b) => b.total - a.total || b.current_count - a.current_count || a.slack_id.localeCompare(b.slack_id));
}
export async function getProgressLeaderboard(days, now = new Date(), limit = 15) { return (await progressRows(days, now)).slice(0, limit); }
export async function getProgressForUser(slackId, days, now = new Date()) { return (await progressRows(days, now)).find((row) => row.slack_id === slackId) || null; }

export async function logAnswers(slackId, delta, loggedAtIso = null) {
  if (!Number.isInteger(delta)) throw new Error('Answer delta must be an integer.');
  if (delta === 0) return;
  checked(await supabase.from('answer_logs').insert({ slack_id: slackId, delta, logged_at: loggedAtIso || isoNow() }));
}
async function logsFor(slackId, startIso, endIso) {
  return checked(await supabase.from('answer_logs').select('delta').eq('slack_id', slackId).gte('logged_at', startIso).lt('logged_at', endIso).limit(10000));
}
export async function getSumForRange(slackId, startIso, endIso) { return (await logsFor(slackId, startIso, endIso)).reduce((sum, row) => sum + row.delta, 0); }
export async function getAllTimeSum(slackId) {
  const rows = checked(await supabase.from('answer_logs').select('delta').eq('slack_id', slackId).limit(10000));
  return rows.reduce((sum, row) => sum + row.delta, 0);
}
export async function setTodayTotal(slackId, targetTodayTotal) {
  if (!Number.isInteger(targetTodayTotal) || targetTodayTotal < 0) throw new Error('Today total must be a non-negative integer.');
  const range = getTodayRange();
  const delta = targetTodayTotal - await getSumForRange(slackId, range.startIso, range.endIso);
  if (delta !== 0) await logAnswers(slackId, delta);
  return { delta, total: targetTodayTotal };
}
export async function getLeaderboardForRange(startIso, endIso, limit = 15) {
  const rows = checked(await supabase.from('answer_logs').select('slack_id, delta').gte('logged_at', startIso).lt('logged_at', endIso).limit(10000));
  const totals = new Map();
  for (const row of rows) totals.set(row.slack_id, (totals.get(row.slack_id) || 0) + row.delta);
  const ids = [...totals.entries()].filter(([, total]) => total !== 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([slack_id, total]) => ({ slack_id, total, profile_url: null }));
  for (const row of ids) row.profile_url = await getProfileUrl(row.slack_id);
  return ids;
}
