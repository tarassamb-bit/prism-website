// node --test UI/app/tests/loudness.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loudness } from '../engine/transcript.js';

test('loudness finds the second that jumps above the window and the silent ones', () => {
  // 10 s from 100 s: steady talk at 0.05 RMS, a burst at 0.5 in second 4, silence in seconds 8–9.
  const levels = new Float32Array(1000).map((_, i) => (i >= 800 ? 0 : i >= 400 && i < 500 ? 0.5 : 0.05));
  const result = loudness(levels, 100);
  assert.deepEqual(result.loudMoments, [104]);
  assert.equal(result.medianDb, -26);
  assert.equal(result.peakDb, -6);
  assert.equal(result.quietShare, 0.2);
});

test('loudness is null without audio', () => {
  assert.equal(loudness(new Float32Array(0), 0), null);
});
