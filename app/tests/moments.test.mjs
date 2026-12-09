// node --test UI/app/tests/moments.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as S from '../engine/selection.js';
import { loudness } from '../engine/transcript.js';

const scores = (s) => ({ id: 0, hook: 5, payoff: 5, standalone: 7, emotion: 5, novelty: 5, ...s });

test('emotion weighs more, and a strong reaction escapes the weak-payoff penalty', () => {
  assert.ok(S.parseWindowScore(scores({ emotion: 9 })).score - S.parseWindowScore(scores({ emotion: 1 })).score >= 15);
  const reaction = S.parseWindowScore(scores({ payoff: 3, emotion: 9 })).score;
  const flat = S.parseWindowScore(scores({ payoff: 3, emotion: 4 })).score;
  assert.ok(reaction > flat / 0.7, 'the flat window is penalized, the reaction is not');
  // Missing context is still penalized, whatever the emotion.
  assert.ok(S.parseWindowScore(scores({ standalone: 3, emotion: 10 })).score < S.parseWindowScore(scores({ standalone: 5, emotion: 10 })).score * 0.75);
});

test('scoring frames land on the loud moment when there is one', () => {
  assert.deepEqual(S.scoringFrameTimes({ start: 100, end: 200, loudMoments: [] }), [125, 175]);
  assert.deepEqual(S.scoringFrameTimes({ start: 100, end: 200, loudMoments: [140, 110, 190] }), [125, 140]);
});

test('one long laugh is one loud moment, loudest first', () => {
  // 20 s at 0.05 RMS; seconds 5–7 loud (6 loudest), second 15 a smaller jump.
  const levels = new Float32Array(2000).map((_, i) => (i >= 600 && i < 700 ? 0.6 : i >= 500 && i < 800 ? 0.4 : i >= 1500 && i < 1600 ? 0.2 : 0.05));
  assert.deepEqual(loudness(levels, 0).loudMoments, [6, 15]);
});

test('detail frames spend at most half the stills on loud moments and keep the count', () => {
  const times = S.detailFrameTimes({ start: 0, end: 90, loudMoments: [30, 60, 80] }, 4);
  assert.equal(times.length, 4);
  assert.ok(times.includes(30) && times.includes(60) && !times.includes(80));
  assert.deepEqual(S.detailFrameTimes({ start: 0, end: 90 }, 3), [15, 45, 75]);
  assert.equal(S.detailFrameTimes({ start: 0, end: 90, loudMoments: [30] }, 1).length, 1);
});

test('the listened span holds the build-up before the peak and stays inside the window', () => {
  assert.deepEqual(S.listenSpan({ start: 100, end: 190, loudMoments: [150] }), { start: 130, end: 160, at: 150 });
  assert.deepEqual(S.listenSpan({ start: 100, end: 190, loudMoments: [105] }), { start: 100, end: 130, at: 105 });
  assert.deepEqual(S.listenSpan({ start: 100, end: 190, loudMoments: [189] }), { start: 160, end: 190, at: 189 });
  // Nothing loud: the opening, where the hook is delivered.
  assert.deepEqual(S.listenSpan({ start: 100, end: 120, loudMoments: [] }), { start: 100, end: 120, at: null });
});

test('heard notes keep only valid answers and the known times', () => {
  const span = { start: 130, end: 160, at: 150 };
  assert.deepEqual(S.heardFrom({ reaction: 'laughter', tone: 'funny', emotion: 8.4, at: 999 }, span),
    { start: 130, end: 160, at: 150, reaction: 'laughter', tone: 'funny', emotion: 8 });
  assert.equal(S.heardFrom({ reaction: 'giggle', tone: 'funny', emotion: 8 }, span), null);
  // Nothing enforces the schema: case, spaces and numbers as text still count; an unknown tone is dropped, not the note.
  assert.deepEqual(S.heardFrom({ reaction: ' Laughter', tone: 'joyful', emotion: '7' }, span),
    { start: 130, end: 160, at: 150, reaction: 'laughter', tone: null, emotion: 7 });
  assert.equal(S.heardFrom({ reaction: 'none', tone: 'calm', emotion: 11 }, span), null);
  assert.equal(S.heardFrom(null, span), null);
  const heard = [S.heardFrom({ reaction: 'laughter', tone: 'funny', emotion: 8 }, span),
    S.heardFrom({ reaction: 'none', tone: 'calm', emotion: 2 }, { start: 300, end: 330, at: null })];
  assert.equal(S.heardIn(heard, { start: 140, end: 170 }), '130–160 s, peak at 150 s: laughter, funny voice, felt 8/10');
  assert.equal(S.heardIn(heard, { start: 310, end: 340 }), '300–330 s: no reaction, calm voice, felt 2/10');
  assert.equal(S.heardIn(heard, { start: 0, end: 100 }), '');
});
