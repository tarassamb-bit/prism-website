(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const uk = document.documentElement.lang === 'uk';
  const lab = $('.frame-lab'), crop = $('#framing'), caption = $('#caption');
  const controls = $('#try-form'), words = $('.preview-words');
  const video = lab.querySelector('video');
  const play = $('.clip-play'), seek = $('.clip-time'), follow = $('.clip-track');
  if (uk) {
    caption.defaultValue = 'Чітке приземлення';
    caption.placeholder = 'Введіть текст';
    seek.setAttribute('aria-label', 'Позиція відтворення');
    video.setAttribute('aria-label', 'Стрибок на скейтборді');
  }
  function positionFrame() {
    lab.style.setProperty('--position', crop.value / 100);
  }
  function showCaption() {
    const text = caption.value.trim();
    words.hidden = !text;
    const parts = text.split(/\s+/);
    const emphasis = document.createElement('b');
    emphasis.textContent = parts.pop();
    words.replaceChildren(parts.length ? parts.join(' ') + ' ' : '', emphasis);
    words.dataset.preset = controls.elements.preset.value;
    words.classList.toggle('long-caption', caption.value.length > 23);
  }
  crop.addEventListener('input', () => {
    follow.setAttribute('aria-pressed', 'false');
    positionFrame();
  });
  controls.addEventListener('input', showCaption);
  controls.addEventListener('submit', event => event.preventDefault());
  controls.addEventListener('reset', () => requestAnimationFrame(() => {
    positionFrame();
    showCaption();
    follow.setAttribute('aria-pressed', 'true');
    updateClip();
  }));
  positionFrame();
  showCaption();

  const editorView = $('#editor-view');
  const output = $('.short-output');
  const preview = video.cloneNode(true);
  preview.controls = true;
  preview.muted = true;
  function previewFrame() {
    if (!editorView.open) return;
    // Convert the crop within the visible player to a position in the full video.
    const position = following() && preview.duration
      ? trackedCrop(preview.currentTime / preview.duration)
      : crop.value / 100;
    const visibleTravel = lab.clientWidth / lab.clientHeight - 9/16;
    const offset = (position - .5) * visibleTravel / (16/9 - 9/16);
    preview.style.objectPosition = (50 + 100 * offset) + '% center';
  }
  let frameId;
  function previewTick() {
    previewFrame();
    if (!preview.paused && editorView.open) frameId = requestAnimationFrame(previewTick);
  }
  preview.addEventListener('playing', () => {
    cancelAnimationFrame(frameId);
    previewTick();
  });
  preview.addEventListener('seeked', previewFrame);
  $('.editor-preview').addEventListener('click', () => {
    const paused = video.paused && video.readyState >= 2;
    video.pause();
    preview.preload = 'auto';
    output.replaceChildren(preview, words.cloneNode(true));
    editorView.showModal();
    preview.currentTime = video.currentTime;
    previewFrame();
    if (!paused) preview.play().catch(() => { /* Native controls remain available. */ });
  });
  editorView.addEventListener('close', () => {
    preview.pause();
    cancelAnimationFrame(frameId);
    syncPlayback();
  });
  editorView.addEventListener('click', event => {
    if (event.target === editorView) editorView.close();
  });

  video.muted = true;
  let visible = false, autoPlay = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Sample-specific crop positions, measured across the original 16:9 frame.
  const path = [.20, .24, .29, .35, .41, .47, .53, .59, .66, .79, .91];
  const following = () => follow.getAttribute('aria-pressed') === 'true';
  function trackedCrop(t) {
    const n = t * (path.length - 1), i = Math.min(Math.floor(n), path.length - 2);
    const x = path[i] + (path[i+1] - path[i]) * (n - i);
    const travel = lab.clientWidth / lab.clientHeight - 9/16;
    return Math.max(0, Math.min(1, .5 + (x - .5) * (16/9) / travel));
  }
  function updateClip() {
    if (!video.duration) return;
    const t = video.currentTime / video.duration;
    seek.value = t;
    if (!following()) return;
    crop.value = 100 * trackedCrop(t);
    positionFrame();
  }
  function playbackIcon() {
    play.setAttribute('aria-label', video.paused ? (uk ? 'Відтворити' : 'Play clip') : (uk ? 'Пауза' : 'Pause clip'));
    play.querySelector('path').setAttribute('d', video.paused ? 'M6 3v18l15-9z' : 'M5 4h5v16H5zM14 4h5v16h-5z');
  }
  function syncPlayback() {
    if (visible && autoPlay && !document.hidden && !editorView.open) video.play().catch(playbackIcon);
    else video.pause();
  }
  function tick() {
    updateClip();
    if (!video.paused) requestAnimationFrame(tick);
  }
  video.addEventListener('play', () => { playbackIcon(); tick(); });
  video.addEventListener('pause', playbackIcon);
  video.addEventListener('seeked', updateClip);
  play.addEventListener('click', () => { autoPlay = video.paused; syncPlayback(); });
  seek.addEventListener('input', () => {
    autoPlay = false;
    video.pause();
    const jump = () => { video.currentTime = seek.value * video.duration; };
    if (video.duration) jump();
    else {
      video.addEventListener('loadedmetadata', jump, {once:true});
      video.load();
    }
  });
  follow.addEventListener('click', () => {
    follow.setAttribute('aria-pressed', String(follow.getAttribute('aria-pressed') !== 'true'));
    if (!video.duration) { crop.value = 50; positionFrame(); }
    updateClip();
  });
  document.addEventListener('visibilitychange', syncPlayback);
  new ResizeObserver(updateClip).observe(lab);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncPlayback();
  }).observe(lab);
  playbackIcon();
})();
