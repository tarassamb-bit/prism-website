import assert from 'node:assert/strict';
import test from 'node:test';
import { deadline, KEEP_DAYS, remainingText } from '../retention.js';
import cleanup from '../../api/cleanup.js';

const now = Date.parse('2026-12-15T10:00:00Z');
const project = { updated: '2026-12-14T10:05:00Z', created: '2026-11-28T15:00:00Z' };
test('client deadlines match the job, including the last five minutes of a Free project', () => {
  assert.deepEqual(KEEP_DAYS, cleanup.KEEP_DAYS);
  assert.equal(deadline(project, 'free'), now + 300_000);
  assert.equal(deadline(project, 'studio'), now + 300_000 + 6 * 86_400_000);
  assert.equal(deadline(project, null), null);
  assert.equal(deadline({ updated: 'invalid' }, 'free'), null);
  assert.equal(remainingText(now + 300_000, now), 'Expires in 5m');
  assert.equal(remainingText(now + 300_000, now, true), 'До видалення 5 хв');
  assert.equal(remainingText(now + 59_999, now), 'Expires in less than a minute');
  assert.equal(remainingText(now, now), 'Pending deletion');
  assert.equal(remainingText(now - 60_000, now), 'Pending deletion');
});
