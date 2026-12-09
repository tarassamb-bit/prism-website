// node --test UI/app/tests/sentences.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeSentences, completeSentences } from '../engine/transcript.js';

// From a real run: transcription chunks split one sentence across two cues.
const cues = [
  { text: 'I am a classifier.', start: 0, duration: 3 },
  { text: 'It reads less like a warning and more like', start: 3, duration: 24 },
  { text: 'a dare.', start: 27.2, duration: 1.5 },
  { text: 'to say no, I deleted no.', start: 29, duration: 3 },
];

test('cues split mid-sentence are joined; punctuated ones stay apart', () => {
  const merged = wholeSentences(cues);
  assert.deepEqual(merged.map((c) => c.text), ['I am a classifier.', 'It reads less like a warning and more like a dare.', 'to say no, I deleted no.']);
  assert.equal(merged[1].start, 3);
  assert.equal(merged[1].start + merged[1].duration, 28.7);
});

test('a clip ending on a cue that stops mid-sentence runs on to the sentence end', () => {
  const range = completeSentences(0, 27, cues, { start: 0, end: 40 }, 15, 60);
  assert.equal(range.start + range.duration, 28.7);
});

test('text without sentence punctuation is left as it is', () => {
  const plain = [{ text: 'hello there', start: 0, duration: 2 }, { text: 'general kenobi', start: 2.1, duration: 2 }];
  assert.equal(wholeSentences(plain).length, 2);
});
