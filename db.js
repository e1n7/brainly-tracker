import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import dotenv from 'dotenv';

dotenv.config();

const databasePath = process.env.DATABASE_PATH || './brainly.db';
export const timezone = process.env.TRACKER_TIMEZONE || 'UTC';

if (!['UTC', 'Asia/Manila'].includes(timezone)) {
  console.warn(`TRACKER_TIMEZONE=${timezone} is accepted as an IANA timezone; verify it is supported by Node.`);
}

export const db = new Database(databasePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS ambassadors (
    slack_id TEXT PRIMARY KEY,
    profile_url TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS answer_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slack_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    logged_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS brainly_syncs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slack_id TEXT NOT NULL,
    profile_url TEXT NOT NULL,
    brainly_name TEXT,
    brainly_count INTEGER NOT NULL,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_answer_logs_slack_logged
    ON answer_logs (slack_id, logged_at);
  CREATE INDEX IF NOT EXISTS idx_brainly_syncs_slack_synced
    ON brainly_syncs (slack_id, synced_at);
`);
for (const statement of [
  'ALTER TABLE ambassadors ADD COLUMN brainly_name TEXT',
  'ALTER TABLE ambassadors ADD COLUMN brainly_count INTEGER',
  'ALTER TABLE ambassadors ADD COLUMN synced_at TEXT',
  'ALTER TABLE ambassadors ADD COLUMN sync_error TEXT',
  'ALTER TABLE ambassadors ADD COLUMN sync_token_hash TEXT',
  'ALTER TABLE ambassadors ADD COLUMN sync_token_expires_at TEXT'
]) {
  try { db.exec(statement); } catch (error) { if (!String(error.message).includes('duplicate column name')) throw error; }
}

const isoNow = () => new Date().toISOString();
const partsFor = (date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date).reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
};

// Convert a calendar date/time in the configured zone into a UTC Date.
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

const startOfDay = (date = new Date()) => {
  const p = partsFor(date);
  return zonedDate(p.year, p.month, p.day);
};
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);
const endFromStart = (start) => addDays(start, 1);
const dateKey = (date) => { const p = partsFor(date); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; };

export const getTodayRange = (date = new Date()) => {
  const start = startOfDay(date);
  return { startIso: start.toISOString(), endIso: endFromStart(start).toISOString() };
};

export const getWeekRange = (date = new Date()) => {
  const start = startOfDay(date);
  const weekday = new Date(`${dateKey(start)}T00:00:00Z`).getUTCDay();
  const daysFromMonday = (weekday + 6) % 7;
  const monday = addDays(start, -daysFromMonday);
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

export function setProfileUrl(slackId, url) {
  const now = isoNow();
  db.prepare(`INSERT INTO ambassadors (slack_id, profile_url, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(slack_id) DO UPDATE SET profile_url = excluded.profile_url, updated_at = excluded.updated_at`).run(slackId, url, now);
}
export const getProfileUrl = (slackId) => db.prepare('SELECT profile_url FROM ambassadors WHERE slack_id = ?').get(slackId)?.profile_url || null;
export const getAmbassador = (slackId) => db.prepare('SELECT * FROM ambassadors WHERE slack_id = ?').get(slackId) || null;
export function issueSyncToken(slackId, expiresInMinutes = 30) {
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60000).toISOString();
  db.prepare('UPDATE ambassadors SET sync_token_hash = ?, sync_token_expires_at = ?, updated_at = ? WHERE slack_id = ?').run(hash, expiresAt, isoNow(), slackId);
  return { token, expiresAt };
}
export const getAmbassadorBySyncToken = (token) => {
  if (!token) return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare('SELECT * FROM ambassadors WHERE sync_token_hash = ?').get(hash);
  return row && row.sync_token_expires_at && Date.parse(row.sync_token_expires_at) > Date.now() ? row : null;
};
export const clearSyncToken = (slackId) => db.prepare('UPDATE ambassadors SET sync_token_hash = NULL, sync_token_expires_at = NULL WHERE slack_id = ?').run(slackId);
export function saveBrainlySync(slackId, { url, name, count, syncedAt = isoNow() }) {
  const save = db.transaction(() => {
    db.prepare(`UPDATE ambassadors SET profile_url = ?, brainly_name = ?, brainly_count = ?, synced_at = ?, sync_error = NULL,
      sync_token_hash = NULL, sync_token_expires_at = NULL, updated_at = ? WHERE slack_id = ?`).run(url, name || null, count, syncedAt, isoNow(), slackId);
    db.prepare('INSERT INTO brainly_syncs (slack_id, profile_url, brainly_name, brainly_count, synced_at) VALUES (?, ?, ?, ?, ?)').run(slackId, url, name || null, count, syncedAt);
  });
  save();
}
export const getSyncedLeaderboard = (limit = 15) => db.prepare(`SELECT slack_id, profile_url, brainly_name, brainly_count, synced_at
  FROM ambassadors WHERE brainly_count IS NOT NULL ORDER BY brainly_count DESC, slack_id ASC LIMIT ?`).all(limit);

function progressRows(days, now = new Date()) {
  if (!Number.isInteger(days) || days <= 0) throw new Error('Progress period must be a positive number of days.');
  const endIso = now.toISOString();
  const startIso = new Date(now.getTime() - days * 86400000).toISOString();
  const snapshots = db.prepare('SELECT * FROM brainly_syncs WHERE synced_at < ? ORDER BY slack_id, synced_at, id').all(endIso);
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
    return [{
      slack_id: latest.slack_id,
      profile_url: latest.profile_url,
      brainly_name: latest.brainly_name,
      total: Math.max(0, latest.brainly_count - first.brainly_count),
      current_count: latest.brainly_count,
      sync_count: current.length,
      has_baseline: Boolean(baseline)
    }];
  }).sort((a, b) => b.total - a.total || b.current_count - a.current_count || a.slack_id.localeCompare(b.slack_id));
}
export const getProgressLeaderboard = (days, now = new Date(), limit = 15) => progressRows(days, now).slice(0, limit);
export const getProgressForUser = (slackId, days, now = new Date()) => progressRows(days, now).find((row) => row.slack_id === slackId) || null;

export function logAnswers(slackId, delta, loggedAtIso = null) {
  if (!Number.isInteger(delta)) throw new Error('Answer delta must be an integer.');
  if (delta === 0) return;
  db.prepare('INSERT INTO answer_logs (slack_id, delta, logged_at) VALUES (?, ?, ?)').run(slackId, delta, loggedAtIso || isoNow());
}

export function getSumForRange(slackId, startIso, endIso) {
  return db.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM answer_logs WHERE slack_id = ? AND logged_at >= ? AND logged_at < ?').get(slackId, startIso, endIso).total;
}
export const getAllTimeSum = (slackId) => db.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM answer_logs WHERE slack_id = ?').get(slackId).total;

export function setTodayTotal(slackId, targetTodayTotal) {
  if (!Number.isInteger(targetTodayTotal) || targetTodayTotal < 0) throw new Error('Today total must be a non-negative integer.');
  const range = getTodayRange();
  const delta = targetTodayTotal - getSumForRange(slackId, range.startIso, range.endIso);
  if (delta !== 0) logAnswers(slackId, delta);
  return { delta, total: targetTodayTotal };
}

export function getLeaderboardForRange(startIso, endIso, limit = 15) {
  return db.prepare(`SELECT a.slack_id, COALESCE(SUM(a.delta), 0) AS total, am.profile_url
    FROM answer_logs a LEFT JOIN ambassadors am ON am.slack_id = a.slack_id
    WHERE a.logged_at >= ? AND a.logged_at < ? GROUP BY a.slack_id
    HAVING total != 0 ORDER BY total DESC, a.slack_id ASC LIMIT ?`).all(startIso, endIso, limit);
}
