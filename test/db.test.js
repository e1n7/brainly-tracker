import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.TRACKER_TIMEZONE = 'UTC';
const db = await import('../db.js');

test('today, week, and month ranges use expected UTC boundaries', () => {
  const date = new Date('2026-12-23T14:00:00.000Z');
  assert.deepEqual(db.getTodayRange(date), { startIso: '2026-12-23T00:00:00.000Z', endIso: '2026-12-24T00:00:00.000Z' });
  assert.deepEqual(db.getWeekRange(date), { startIso: '2026-12-21T00:00:00.000Z', endIso: '2026-12-28T00:00:00.000Z' });
  assert.deepEqual(db.getMonthRange('2026-12'), { startIso: '2026-12-01T00:00:00.000Z', endIso: '2027-01-01T00:00:00.000Z', label: '2026-12' });
});

test('all-time range remains open for legacy manual totals', () => {
  assert.deepEqual(db.getAllTimeRange(), { startIso: '0000-01-01T00:00:00.000Z', endIso: '9999-12-31T23:59:59.999Z' });
});
