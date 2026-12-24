import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brainly-tracker-'));
process.env.DATABASE_PATH = path.join(tempDir, 'test.db');
process.env.TRACKER_TIMEZONE = 'UTC';
const db = await import('../db.js');

test.after(() => {
  db.db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('today, week, and month ranges use expected UTC boundaries', () => {
  const date = new Date('2026-12-23T14:00:00.000Z');
  assert.deepEqual(db.getTodayRange(date), { startIso: '2026-12-23T00:00:00.000Z', endIso: '2026-12-24T00:00:00.000Z' });
  assert.deepEqual(db.getWeekRange(date), { startIso: '2026-12-21T00:00:00.000Z', endIso: '2026-12-28T00:00:00.000Z' });
  assert.deepEqual(db.getMonthRange('2026-12'), { startIso: '2026-12-01T00:00:00.000Z', endIso: '2027-01-01T00:00:00.000Z', label: '2026-12' });
});

test('append-only logging and set-today adjustment preserve math', () => {
  const today = db.getTodayRange();
  const yesterday = new Date(today.startIso).getTime() - 86400000;
  db.logAnswers('U1', 3, new Date(new Date(today.startIso).getTime() + 3600000).toISOString());
  db.logAnswers('U1', 2, new Date(yesterday + 3600000).toISOString());
  assert.equal(db.getSumForRange('U1', today.startIso, today.endIso), 3);
  assert.equal(db.getAllTimeSum('U1'), 5);
  const result = db.setTodayTotal('U1', 8);
  assert.deepEqual(result, { delta: 5, total: 8 });
  assert.equal(db.getSumForRange('U1', today.startIso, today.endIso), 8);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM answer_logs WHERE slack_id = ?').get('U1').count, 3);
});

test('leaderboard ranks users within a range and stores profile links', () => {
  const today = db.getTodayRange();
  const firstHour = new Date(new Date(today.startIso).getTime() + 3600000).toISOString();
  const secondHour = new Date(new Date(today.startIso).getTime() + 7200000).toISOString();
  db.setProfileUrl('U2', 'https://brainly.com/profile/u2');
  db.logAnswers('U2', 10, firstHour);
  db.logAnswers('U3', 4, secondHour);
  const rows = db.getLeaderboardForRange(today.startIso, today.endIso);
  assert.deepEqual(rows.slice(0, 3).map((row) => [row.slack_id, row.total]), [['U2', 10], ['U1', 8], ['U3', 4]]);
  assert.equal(rows[0].profile_url, 'https://brainly.com/profile/u2');
});

test('sync tokens expire, are single-use, and persist the synced count', () => {
  db.setProfileUrl('SYNC1', 'https://brainly.ph/app/profile/44277290');
  const issued = db.issueSyncToken('SYNC1');
  assert.equal(db.getAmbassadorBySyncToken(issued.token).slack_id, 'SYNC1');

  db.saveBrainlySync('SYNC1', {
    url: 'https://brainly.ph/app/profile/44277290',
    name: 'Sefton',
    count: 18858,
    syncedAt: '2026-12-24T04:00:00.000Z'
  });
  const saved = db.getAmbassador('SYNC1');
  assert.equal(saved.brainly_name, 'Sefton');
  assert.equal(saved.brainly_count, 18858);
  assert.equal(saved.synced_at, '2026-12-24T04:00:00.000Z');
  assert.equal(db.getAmbassadorBySyncToken(issued.token), null);

  const expired = db.issueSyncToken('SYNC1', -1);
  assert.equal(db.getAmbassadorBySyncToken(expired.token), null);
});

test('historical sync snapshots calculate progress for selected periods', () => {
  db.setProfileUrl('HIST1', 'https://brainly.ph/app/profile/history');
  db.saveBrainlySync('HIST1', { url: 'https://brainly.ph/app/profile/history', name: 'History', count: 100, syncedAt: '2026-12-01T00:00:00.000Z' });
  db.saveBrainlySync('HIST1', { url: 'https://brainly.ph/app/profile/history', name: 'History', count: 110, syncedAt: '2026-12-10T00:00:00.000Z' });
  db.saveBrainlySync('HIST1', { url: 'https://brainly.ph/app/profile/history', name: 'History', count: 125, syncedAt: '2026-12-20T00:00:00.000Z' });
  const now = new Date('2026-12-24T00:00:00.000Z');
  assert.equal(db.getProgressForUser('HIST1', 14, now).total, 25);
  assert.equal(db.getProgressForUser('HIST1', 14, now).has_baseline, true);
  db.setProfileUrl('HIST2', 'https://brainly.ph/app/profile/history2');
  db.saveBrainlySync('HIST2', { url: 'https://brainly.ph/app/profile/history2', name: 'New', count: 50, syncedAt: '2026-12-20T00:00:00.000Z' });
  assert.equal(db.getProgressForUser('HIST2', 1, new Date('2026-12-21T00:00:00.000Z')).total, 0);
});
