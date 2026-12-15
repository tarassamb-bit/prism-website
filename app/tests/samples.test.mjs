import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { samples, initialEdit, sampleSegment, sampleUrl, attribution } from '../../samples.js';
import { elements } from '../engine/captions.js';
import { layoutAt } from '../engine/render.js';
import { mediabunny } from '../engine/media.js';

const asset = path => readFile(new URL('../..' + path, import.meta.url));
const credits = (await asset('/assets/samples/credits.txt')).toString();
for (const sample of Object.values(samples)) {
  test(sample.id + ' includes source, author and license with each local media format', async () => {
    const { Input, ALL_FORMATS, BufferSource } = await mediabunny();
    for (const info of [sample.author, sample.work, sample.source, sample.license, sample.licenseUrl, sample.music].filter(Boolean)) {
      assert.ok(credits.includes(info), info);
      assert.ok(attribution(sample).includes(info), info);
    }
    assert.ok((await asset(sampleUrl(sample, 'jpg'))).length);
    assert.ok((await asset('/assets/samples/' + sample.id + '-strip.jpg')).length);
    for (const [ext, video, audio] of [['mp4', 'avc', 'aac'], ['webm', 'vp9', 'opus']]) {
      const file = await asset(sampleUrl(sample, ext));
      const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(file) });
      try {
        const picture = await input.getPrimaryVideoTrack();
        assert.equal(picture.codec, video);
        assert.equal(picture.displayWidth / picture.displayHeight, 16 / 9);
        assert.equal((await input.getPrimaryAudioTrack()).codec, audio);
        assert.ok(Math.abs((await input.computeDuration()) - sample.length) < .1);
      } finally { input.dispose(); }
    }
  });

  test(sample.id + ' preserves spoken timing, trim handles and camera positions', () => {
    const edit = initialEdit(sample);
    const segment = sampleSegment(sample, edit);
    assert.ok(0 < edit.start && edit.start < edit.end && edit.end < sample.length);
    assert.ok(sample.offset + sample.length < sample.original);
    let end = 0;
    for (const [from, to, text, starts] of sample.cues) {
      assert.ok(from >= end && from < to && to <= sample.length);
      end = to;
      if (!starts) continue;
      const words = segment.speechWords.filter(w => w.start >= from - edit.start && w.start < to - edit.start);
      assert.equal(words.map(w => w.text).join(' '), text);
      assert.deepEqual(words.map(w => w.start), starts.map(s => s - edit.start));
      assert.ok(words.every(w => w.duration > 0 && w.start + w.duration <= to - edit.start + 1e-6));
    }
    assert.equal(elements(segment)[0].start, 0);
    const first = segment.speechWords[0];
    edit.start = segment.start + first.start + first.duration / 2;
    edit.end = edit.start + 1.5;
    const trimmed = sampleSegment(sample, edit);
    assert.ok(trimmed.speechWords[0].start < 0);
    assert.ok(elements(trimmed).every(layer => layer.start >= 0 && layer.start + layer.duration <= trimmed.duration + 1e-6));
    const at = (clip, t) => layoutAt(clip, t, 1280, 720)[0].sx;
    assert.ok(Math.abs(at(trimmed, .2) - at(segment, edit.start - segment.start + .2)) < .001);
    edit.framing = 'fit';
    assert.equal(layoutAt(sampleSegment(sample, edit), 0, 1280, 720)[0].kind, 'fit');
    edit.framing = 'manual';
    edit.pan = 0;
    assert.equal(at(sampleSegment(sample, edit), .3), 0);
  });
}

test('caption edits and reset leave the original example unchanged', () => {
  const item = samples.explainer, original = initialEdit(item), edit = initialEdit(item);
  edit.captions[0] = 'Власний текст';
  edit.captions[1] = '   ';
  const segment = sampleSegment(item, edit);
  assert.equal(segment.captions[0].text, edit.captions[0]);
  assert.equal(segment.captions.length, item.cues.length - 1);
  assert.ok(elements(segment)[0].text.includes('Власний'));
  edit.style = 'off';
  assert.deepEqual(elements(sampleSegment(item, edit)), []);
  assert.deepEqual(initialEdit(item), original);
});
