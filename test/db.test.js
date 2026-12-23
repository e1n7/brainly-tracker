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
  db.logAnswers('U1', 3, '2026-12-23T10:00:00.000Z');
  db.logAnswers('U1', 2, '2026-12-22T10:00:00.000Z');
  assert.equal(db.getSumForRange('U1', '2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z'), 3);
  assert.equal(db.getAllTimeSum('U1'), 5);
  const result = db.setTodayTotal('U1', 8);
  assert.deepEqual(result, { delta: 5, total: 8 });
  assert.equal(db.getSumForRange('U1', '2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z'), 8);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS count FROM answer_logs WHERE slack_id = ?').get('U1').count, 3);
});

test('leaderboard ranks users within a range and stores profile links', () => {
  db.setProfileUrl('U2', 'https://brainly.com/profile/u2');
  db.logAnswers('U2', 10, '2026-12-23T11:00:00.000Z');
  db.logAnswers('U3', 4, '2026-12-23T12:00:00.000Z');
  const rows = db.getLeaderboardForRange('2026-12-23T00:00:00.000Z', '2026-12-24T00:00:00.000Z');
  assert.deepEqual(rows.slice(0, 3).map((row) => [row.slack_id, row.total]), [['U2', 10], ['U1', 8], ['U3', 4]]);
  assert.equal(rows[0].profile_url, 'https://brainly.com/profile/u2');
});
