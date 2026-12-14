// Run from localhost. Uses the public sample clips and never touches an account.
import { frameImage, mediabunny, openSource } from '../engine/media.js';
import { render } from '../engine/render.js';

export async function checkSampleClips() {
  const m = await mediabunny();
  const results = [];
  for (const name of ['skate.mp4', 'wave.mp4', 'skate.webm', 'wave.webm']) {
    const response = await fetch('/assets/' + name);
    if (!response.ok) throw new Error('Missing fixture ' + name);
    const blob = await response.blob();
    const file = new File([blob], name, { type: blob.type });
    const input = new m.Input({ formats: m.ALL_FORMATS, source: new m.BlobSource(file) });
    let supported;
    try {
      supported = await (await input.getPrimaryVideoTrack()).canDecode();
    } finally { input.dispose(); }
    let source;
    try {
      source = await openSource(file);
      if (!await frameImage(source, .5, 120)) throw new Error('Missing decoded frame for ' + name);
      results.push({ name, decoded: true });
    } catch (error) {
      if (supported || error.failure !== 'unsupportedVideo' || !error.message.includes('convert')) throw error;
      results.push({ name, decoded: false, recovery: error.message });
    } finally { source?.input.dispose(); }
  }
  const sample = results.find(item => item.decoded);
  if (!sample) throw new Error('Neither sample format decoded');
  const source = await openSource(await (await fetch('/assets/' + sample.name)).blob());
  try {
    const output = await render(source, { start: 0, duration: .6, isMuted: true, captions: [] },
      { width: 360, height: 640, bitrate: 750000 });
    if (!output.size || output.type !== 'video/mp4') throw new Error('No MP4 output');
    results.push({ exported: output.size });
  } finally { source.input.dispose(); }
  return results;
}
