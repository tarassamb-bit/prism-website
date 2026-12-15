import { samples, initialEdit, sampleSegment, sourceClock, sampleUrl, attribution } from './samples.js';
import { samplePlayer } from './sample-player.js';
import { CAPTION_STYLES, STYLE_TITLES } from './app/engine/models.js';
import { CAPTION_LEAD } from './app/engine/captions.js';
import { openSource, mediabunny } from './app/engine/media.js';
import { render, exportSettings } from './app/engine/render.js';

const $ = (selector) => document.querySelector(selector);
const choices = [...document.querySelectorAll('[data-sample]')];
const tabs = [...document.querySelectorAll('.sample-tabs button')];
const video = $('#source'), transcript = $('#transcript'), status = $('#status'), download = $('#export');
const edits = new Map(), changed = new Set();
const uk = document.documentElement.lang === 'uk';
let sample, edit, format, controller;
const player = samplePlayer({
  video, canvas: $('#output'), play: $('#play'), slider: $('#seek'), clock: $('#time'), error: $('#player-error'), watermark: true,
  onFrame(time, crop, width) {
    const guide = $('#crop-window');
    guide.hidden = crop.kind === 'fit';
    guide.style.left = crop.sx / width * 100 + '%';
    guide.style.width = crop.sw / width * 100 + '%';
    const current = time + edit.start + CAPTION_LEAD;
    sample.cues.forEach(([from, to], i) => {
      const row = transcript.children[i];
      const active = !row.hidden && from <= current && current < to;
      if (row.classList.contains('active') === active) return;
      row.classList.toggle('active', active);
      if (active && !video.paused && !transcript.matches(':hover, :focus-within')) {
        const y = row.offsetTop;
        if (y < transcript.scrollTop || y + row.offsetHeight > transcript.scrollTop + transcript.clientHeight) {
          transcript.scrollTop = Math.max(0, y - transcript.clientHeight / 3);
        }
      }
    });
  },
});
$('#output').addEventListener('click', player.toggle);
const own = $('#own-video');
const workflow = new URLSearchParams(location.search).get('workflow') === 'live' ? 'live' : 'video';
const destination = workflow === 'live' ? '/app/live/new' : '/app/create';
if (own.pathname === '/app/') own.href = destination;
else {
  own.href = '/signup?next=' + encodeURIComponent(destination);
  if (workflow === 'live') own.firstChild.textContent = 'Clip a live stream ';
  window.prismHandoff?.bind([own], () => workflow, player.pause);
}
for (const style of CAPTION_STYLES.slice(1)) $('#style').add(new Option(STYLE_TITLES[style], style));
$('#style').add(new Option('Off', 'off'));

function credit() {
  const link = (text, href) => Object.assign(document.createElement('a'), { textContent: text, href, target: '_blank', rel: 'noopener noreferrer' });
  const box = $('#attribution');
  box.replaceChildren(link(sample.work, sample.source), ' · ' + sample.author + ' · ', link(sample.license, sample.licenseUrl));
  if (sample.people) box.append(' · ' + sample.people);
  if (sample.music) box.append(' · ' + (uk ? 'Музика' : 'Music') + ' — ' + sample.music + ' (', link('CC BY 4.0', sample.musicLicense), ')');
}
function buildTranscript() {
  transcript.replaceChildren();
  sample.cues.forEach(([from], i) => {
    const row = document.createElement('div');
    row.className = 'cue';
    const time = sourceClock(from), button = document.createElement('button');
    button.type = 'button';
    button.textContent = time;
    button.setAttribute('aria-label', (uk ? 'Перейти до ' : 'Jump to ') + time);
    const input = document.createElement('input');
    input.type = 'text';
    input.lang = sample.language;
    input.translate = false;
    input.maxLength = 100;
    input.value = edit.captions[i];
    input.setAttribute('aria-label', (uk ? 'Субтитри ' : 'Caption ') + (i + 1));
    const jump = () => player.seek(Math.max(edit.start, from + .04));
    button.addEventListener('click', jump);
    input.addEventListener('focus', jump);
    input.addEventListener('input', () => { edit.captions[i] = input.value; update(); });
    row.append(button, input);
    transcript.append(row);
  });
}

function syncControls() {
  $('#style').value = edit.style;
  $('#position').value = edit.position;
  $('#position').disabled = edit.style === 'off';
  $('#layout').value = edit.framing;
  $('#pan-label').hidden = edit.framing === 'fit';
  $('#pan').value = Math.round(edit.pan * 100);
  $('#frame-help').textContent = {
    follow: 'The crop follows a prepared camera path. Shift it left or right to adjust the framing.',
    manual: 'Keep one part of the picture in frame throughout the Short.',
    fit: 'The full video appears over a blurred background.',
  }[edit.framing];
  for (const id of ['start', 'end']) {
    const slider = $('#' + id);
    slider.min = id === 'start' ? 0 : (edit.start + 1).toFixed(2);
    slider.max = id === 'start' ? (edit.end - 1).toFixed(2) : sample.length;
    slider.value = edit[id];
    const value = edit[id].toFixed(2) + (uk ? ' с' : ' s');
    slider.setAttribute('aria-valuetext', value);
    slider.previousElementSibling.textContent = value;
  }
  $('#selection').textContent = sourceClock(sample.offset + edit.start) + ' – ' + sourceClock(sample.offset + edit.end);
  $('.source-timeline i').style.left = (sample.offset + edit.start) / sample.original * 100 + '%';
  $('.source-timeline i').style.width = (edit.end - edit.start) / sample.original * 100 + '%';
  sample.cues.forEach(([from, to], i) => {
    transcript.children[i].hidden = to <= edit.start || from >= edit.end;
  });
}
function message(text, error = false) {
  status.textContent = text;
  status.dataset.error = String(error);
}
function idleMessage() {
  if (format === null) message('You can edit and play here. To export, open this page in a browser with video encoding.');
  else message('Edits stay in this tab.');
}
function update() {
  syncControls();
  player.update(sampleSegment(sample, edit));
  idleMessage();
  if (!changed.has(sample.id)) {
    changed.add(sample.id);
    window.prismTrack?.('sample_edited', { sample: sample.id });
  }
}
function select(item) {
  if (controller || !item || item === sample) return;
  if (!edits.has(item.id)) edits.set(item.id, initialEdit(item));
  edit = edits.get(item.id);
  if (!sample) {
    const style = new URLSearchParams(location.search).get('style');
    if (CAPTION_STYLES.includes(style) && style !== 'auto') edit.style = style;
  }
  sample = item;
  for (const choice of choices) choice.setAttribute('aria-pressed', String(choice.dataset.sample === sample.id));
  $('#sample-title').textContent = sample.title;
  $('#sample-why').textContent = sample.why;
  $('#source-length').textContent = $('#original-end').textContent = sourceClock(sample.original);
  credit();
  buildTranscript();
  syncControls();
  idleMessage();
  player.load(sample, sampleSegment(sample, edit));
  window.prismTrack?.('sample_opened', { sample: sample.id });
}
for (const choice of choices) choice.addEventListener('click', () => {
  select(samples[choice.dataset.sample]);
  const url = new URL(location.href);
  url.searchParams.set('clip', sample.id);
  url.searchParams.delete('style');
  history.replaceState(null, '', url.pathname + url.search);
});
for (const tab of tabs) tab.addEventListener('click', () => {
  for (const button of tabs) {
    button.setAttribute('aria-pressed', String(tab === button));
    $('#' + button.getAttribute('aria-controls')).hidden = tab !== button;
  }
});
for (const id of ['style', 'position', 'layout', 'pan', 'start', 'end']) {
  $('#' + id).addEventListener('input', (event) => {
    const { value } = event.target;
    if (id === 'layout') { edit.framing = value; edit.pan = .5; }
    else if (id === 'pan') edit.pan = Number(value) / 100;
    else if (id === 'start' || id === 'end') edit[id] = Number(value);
    else edit[id] = value;
    update();
    if (id === 'start' || id === 'end') player.seek(id === 'start' ? edit.start : edit.end - .05);
  });
}
$('#reset').addEventListener('click', () => {
  Object.assign(edit, initialEdit(sample));
  buildTranscript();
  syncControls();
  player.update(sampleSegment(sample, edit));
  player.seek(edit.start);
  idleMessage();
});
const requested = new URLSearchParams(location.search).get('clip');
select(Object.values(samples).find((s) => s.id === requested) ?? (uk ? samples.explainer : samples.podcast));

// Encoding is optional. The rest of the editor works with just native playback and a 2D canvas.
async function exportFormat() {
  if (!['VideoEncoder', 'VideoDecoder', 'OffscreenCanvas'].every((name) => name in window)) return null;
  const { canEncodeVideo } = await mediabunny();
  for (const [ext, codec, mime] of [['mp4', 'avc', 'video/mp4; codecs="avc1.64001f, mp4a.40.2"'], ['webm', 'vp9', 'video/webm; codecs="vp9, opus"']]) {
    if (!video.canPlayType(mime)) continue;
    const settings = { ...exportSettings('small'), codec };
    const { width, height, bitrate } = settings;
    if (await canEncodeVideo(codec, { width, height, bitrate }).catch(() => false)) return { ext, settings };
  }
  return null;
}
exportFormat().catch(() => null).then((supported) => {
  format = supported;
  download.disabled = !format;
  if (format) download.querySelector('span').textContent = (uk ? 'Експортувати ' : 'Export ') + (format.ext === 'mp4' ? 'MP4' : 'WebM');
  idleMessage();
});
$('#cancel').addEventListener('click', () => controller?.abort());
download.addEventListener('click', async () => {
  if (!format || controller) return;
  player.pause();
  controller = new AbortController();
  const { signal } = controller;
  const progress = $('#progress'), cancel = $('#cancel');
  for (const el of [...choices, $('#settings'), $('#reset'), download]) el.disabled = true;
  progress.hidden = cancel.hidden = false;
  progress.value = 0;
  message('Preparing your download…');
  let source;
  try {
    const response = await fetch(sampleUrl(sample, format.ext), { signal });
    if (!response.ok) throw new Error('Sample unavailable');
    const file = new File([await response.blob()], sample.id + '.' + format.ext, { type: 'video/' + format.ext });
    source = await openSource(file);
    source.audio ??= await source.input.getPrimaryAudioTrack();
    if (!source.audio) throw new Error('Audio unavailable');
    const blob = await render(source, sampleSegment(sample, edit), {
      ...format.settings, signal, copyAudio: true, metadata: { title: sample.title, description: attribution(sample) },
      progress: (fraction) => { progress.value = fraction; },
    });
    signal.throwIfAborted();
    const link = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob), download: 'Relio-' + sample.id + '.' + format.ext,
    });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    window.prismTrack?.('sample_exported', { sample: sample.id });
    message('Download started. The file includes footage credits.');
  } catch {
    if (signal.aborted) message('Export cancelled.');
    else message('Couldn’t export this clip. Check your connection or try another browser. Your edits are still here.', true);
  } finally {
    source?.input.dispose();
    for (const el of [...choices, $('#settings'), $('#reset'), download]) el.disabled = false;
    progress.hidden = cancel.hidden = true;
    controller = null;
  }
});
