// The same renderer, crop path and caption timing as an exported Short. A native video element
// supplies frames and sound, so even visitors without WebCodecs can play and edit the examples.
import { drawFrame, layoutAt, loadWatermark, drawWatermark } from './app/engine/render.js';
import { elements, drawCaptions } from './app/engine/captions.js';
import { sampleUrl, sourceClock } from './samples.js';

const fonts = Promise.all([document.fonts.load('800 66px "Relio Captions"', 'Aa Яя Її'), document.fonts.load('500 46px Sora')]).catch(() => {});

export function samplePlayer({ video, canvas, play, slider, clock, error, watermark = false, onFrame, onPlay, onEnd }) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const uk = document.documentElement.lang === 'uk';
  let sample, segment, layers, animation, poster, ready = false, autoplay = false, loaded = false;
  const end = () => segment.start + segment.duration;
  const frame = { draw: (c, x, y, w, h) => c.drawImage(loaded ? video : poster, x, y, w, h) };
  function paint() {
    if (!segment || !ready || (!loaded && !poster?.naturalWidth)) return;
    const time = loaded ? Math.max(0, Math.min(segment.duration, video.currentTime - segment.start)) : 0;
    const width = loaded ? video.videoWidth : poster.naturalWidth;
    const height = loaded ? video.videoHeight : poster.naturalHeight;
    if (!width || !height) return;
    ctx.setTransform(canvas.width / 1080, 0, 0, canvas.height / 1920, 0, 0);
    drawFrame(ctx, frame, segment, width, height, time);
    drawCaptions(ctx, layers, time);
    if (watermark) drawWatermark(ctx, time);
    slider.value = time;
    const elapsed = sourceClock(time), reading = elapsed + ' / ' + sourceClock(Math.round(segment.duration));
    if (slider.getAttribute('aria-valuetext') !== reading) slider.setAttribute('aria-valuetext', reading);
    const display = watermark ? reading : elapsed;
    if (clock.textContent !== display) clock.textContent = display;
    onFrame?.(time, layoutAt(segment, time, width, height)[0], width);
  }
  function tick() {
    if (video.paused || video.ended) return;
    if (!video.seeking && video.currentTime >= end() - .02) {
      onEnd?.();
      video.currentTime = segment.start;
    }
    paint();
    animation = requestAnimationFrame(tick);
  }
  function transport() {
    cancelAnimationFrame(animation);
    play.dataset.playing = String(!video.paused);
    play.setAttribute('aria-label', video.paused ? (uk ? 'Відтворити' : 'Play') : (uk ? 'Пауза' : 'Pause'));
    if (!video.paused) tick();
    else paint();
  }
  function start(automatic = false) {
    if (video.error || (automatic && document.hidden)) return;
    if (video.currentTime >= end() - .02 || video.currentTime < segment.start) video.currentTime = segment.start;
    video.play().catch((cause) => {
      if (cause.name === 'AbortError') return;
      transport();
      if (!automatic) error.hidden = false;
    });
  }
  function pause() { autoplay = false; video.pause(); }
  function toggle() {
    if (!segment || play.disabled) return;
    if (video.paused) start(); else pause();
  }
  function seek(time) {
    pause();
    video.currentTime = Math.max(segment.start, Math.min(time, end()));
    paint();
  }
  function update(next) {
    segment = next;
    layers = elements(segment);
    slider.max = segment.duration;
    if (loaded && (video.currentTime < segment.start || video.currentTime > end())) seek(segment.start);
    else paint();
  }
  function load(item, next, auto = false) {
    pause();
    autoplay = auto;
    sample = item;
    loaded = false;
    error.hidden = true;
    // Some mobile browsers wait for a user gesture before loading the first frame.
    play.disabled = false;
    slider.disabled = true;
    poster = new Image();
    poster.onload = paint;
    poster.src = video.poster = sampleUrl(sample, 'jpg');
    canvas.style.backgroundImage = 'url("' + video.poster + '")';
    canvas.style.backgroundPosition = (sample.path[0][1] * 100) + '% center';
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    video.src = sampleUrl(sample, video.canPlayType('video/mp4; codecs="avc1.64001f, mp4a.40.2"') ? 'mp4' : 'webm');
    update(next);
    transport();
    video.load();
  }
  Promise.all([fonts, watermark && loadWatermark()]).then(() => { ready = true; paint(); });
  video.addEventListener('loadedmetadata', () => { video.currentTime = segment.start; });
  video.addEventListener('loadeddata', () => {
    loaded = true;
    play.disabled = slider.disabled = false;
    paint();
    if (autoplay) start(true);
  });
  video.addEventListener('playing', () => { error.hidden = true; transport(); onPlay?.(); });
  video.addEventListener('pause', transport);
  video.addEventListener('seeked', paint);
  video.addEventListener('ended', () => {
    if (video.seeking || !video.ended || document.hidden) return;
    onEnd?.();
    start(true);
  });
  video.addEventListener('error', () => {
    if (video.src.endsWith('.mp4') && video.canPlayType('video/webm')) {
      video.src = sampleUrl(sample, 'webm');
      return;
    }
    loaded = false;
    play.disabled = slider.disabled = true;
    error.hidden = false;
    paint();
  });
  play.addEventListener('click', toggle);
  slider.addEventListener('input', () => seek(segment.start + Number(slider.value)));
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  return { load, update, toggle, pause, seek };
}
