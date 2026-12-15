import { samples, initialEdit, sampleSegment, sourceClock } from './samples.js';
import { samplePlayer } from './sample-player.js';

(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  // site.js picks the language (footer choice, else Ukraine's time zones or a Ukrainian browser).
  const uk = document.documentElement.lang === 'uk';
  const copy = {
    videos: 'Відео', liveChoice: 'Стріми', liveSample: 'Приклад чату',
    reaction1: 'Ось зараз…', reaction2: 'Ксилофон?!', reaction3: 'Зробіть кліп!',
    title: 'З довгих відео', into: 'у',
    intro: 'ШІ Relio знаходить цікаві моменти у відео, утримує дію в кадрі й додає субтитри.',
    free: '20 хвилин щомісяця безкоштовно. Картка не потрібна.',
    styles: 'Стиль субтитрів', highlight: 'Виділення', bold: 'Жирний', minimal: 'Мінімалізм',
    demo: 'Автор відео —', follow: 'Стежити', error: 'Відео недоступне. Виберіть інший приклад або оновіть сторінку.',
    preview: 'Переглянути кліп', editorTitle: 'Ваш кліп', close: 'Закрити',
    editTitle: 'Змонтуйте', editEmphasis: 'по-своєму.',
    editHint: 'Перетягніть рамку для ручного кадрування. Введіть текст і виберіть стиль субтитрів.',
    position: 'Положення вертикального кадру', caption: 'Текст субтитрів', reset: 'Скинути',
    offer: 'Більше часу', rate: 'від 9 € на місяць',
    paid: '150 хвилин відео, 25 годин стрімів та експорт без водяного знака.', compare: 'Порівняти тарифи',
    trySample: 'Редагувати приклад', noAccount: 'Без реєстрації',
  };
  if (uk) {
    $('#main').lang = 'uk';
    for (const el of document.querySelectorAll('[data-copy]')) el.textContent = copy[el.dataset.copy];
    document.documentElement.lang = 'uk';
  }

  const source = $('#source'), style = $('#demo-style'), slider = $('#demo-time'), audio = $('#demo-audio');
  const stage = $('.cut-stage'), chat = $('.stream-chat');
  const buttons = document.querySelectorAll('.demo-picker button');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const defaultSample = uk ? samples.explainer : samples.podcast;
  let sample, edit, started = false, finished = false;
  const player = samplePlayer({
    video: source, canvas: $('.cut-vertical canvas'), play: $('#demo-play'), slider,
    clock: $('#demo-clock'), error: $('#demo-error'),
    onFrame(time, crop, width) {
      stage.style.setProperty('--center', (crop.sx + crop.sw / 2) / width * 100 + '%');
      chat.dataset.phase = time < 2 ? 0 : time < 5 ? 1 : 2;
    },
    onPlay() {
      if (!started) window.prismTrack?.('demo_started', { sample: sample.id });
      started = true;
    },
    onEnd() {
      if (!finished) window.prismTrack?.('demo_finished', { sample: sample.id });
      finished = true;
    },
  });
  const stop = player.pause;
  function editorLinks() {
    for (const link of document.querySelectorAll('[data-edit-sample]')) {
      link.href = '/sample?clip=' + sample.id + '&style=' + edit.style + (workflow === 'live' ? '&workflow=live' : '');
    }
  }
  function showExample(item) {
    if (!item || sample === item) return;
    sample = item;
    stage.classList.toggle('show-chat', sample.id === 'gameplay');
    edit = initialEdit(sample);
    started = finished = false;
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.sample === sample.id));
    style.value = edit.style;
    slider.style.setProperty('--frames', 'url("/assets/samples/' + sample.id + '-strip.jpg")');
    $('#demo-length').textContent = sourceClock(sample.original) + ' → ' + sourceClock(Math.round(edit.end - edit.start));
    $('#demo-credit').textContent = sample.author + ' · ' + sample.license;
    source.setAttribute('aria-label', sample.title);
    editorLinks();
    player.load(item, sampleSegment(sample, edit), !reducedMotion);
  }
  stage.addEventListener('click', (event) => {
    if (!event.target.closest('.cut-transport')) player.toggle();
  });
  style.addEventListener('change', () => {
    edit.style = style.value;
    player.update(sampleSegment(sample, edit));
    editorLinks();
  });
  audio.addEventListener('click', () => {
    source.muted = !source.muted;
    audio.setAttribute('aria-pressed', String(!source.muted));
    audio.setAttribute('aria-label', source.muted ? (uk ? 'Увімкнути звук' : 'Turn on sound') : (uk ? 'Вимкнути звук' : 'Mute'));
    if (!source.muted && source.paused) player.toggle();
  });

  // Signed-in visitors keep the normal app links. Only mount Turnstile on an explicit request.
  const entry = $('[data-entry]');
  const signedIn = entry.pathname === '/app/';
  const handoff = window.prismHandoff?.enabled && !signedIn;
  const intro = $('.hero-description'), free = $('.hero-footnote');
  if (handoff) {
    intro.textContent = uk
      ? 'Relio знаходить цікаві моменти й додає субтитри. Отримайте посилання, щоб почати на комп’ютері.'
      : 'Relio finds highlights and adds captions. Get a link to start editing on your computer.';
  }
  free.hidden = signedIn;
  const title = $('[data-copy="title"]');
  const videos = {
    title: title.textContent,
    href: signedIn ? '/app/create' : entry.getAttribute('href'),
    label: entry.firstChild.textContent,
    intro: intro.textContent,
    free: free.textContent,
  };
  const streams = {
    title: uk ? 'Зі стрімів' : 'Turn streams',
    href: signedIn ? '/app/live/new' : '/signup?next=%2Fapp%2Flive%2Fnew',
    label: uk ? 'Нарізати стрім ' : 'Clip a live stream ',
    intro: uk
      ? 'Вставте посилання на Twitch або Kick. Relio знаходить яскраві моменти за реакціями та активністю чату.'
      : 'Relio watches for reactions and bursts of chat on Twitch or Kick, then clips the highlights.',
    free: uk ? '1 година стріму на місяць безкоштовно.' : '1 free live hour a month. No card needed.',
  };
  const choices = document.querySelectorAll('.source-choice button');
  let workflow = 'video';
  function selectSource(isLive, item = isLive ? samples.gameplay : defaultSample) {
    workflow = isLive ? 'live' : 'video';
    if (sample === item) editorLinks();
    else showExample(item);
    const mode = isLive ? streams : videos;
    choices.forEach(button => button.setAttribute('aria-pressed', String(button.id === (isLive ? 'live' : 'video'))));
    title.textContent = mode.title;
    $('.home-hero').classList.toggle('is-live', isLive);
    intro.textContent = mode.intro;
    free.textContent = mode.free;
    entry.href = mode.href;
    document.querySelectorAll('.nav-download, .footer-cta').forEach((link) => { link.href = mode.href; });
    if (!handoff) entry.firstChild.textContent = mode.label;
  }
  for (const button of choices) {
    button.addEventListener('click', () => {
      selectSource(button.id === 'live');
      history.replaceState(null, '', location.pathname + location.search);
    });
  }
  for (const button of buttons) {
    button.addEventListener('click', () => {
      // Previewing a different example must not change the visitor’s chosen workflow.
      showExample(samples[button.dataset.sample]);
    });
  }
  function followSourceLink() {
    if (location.hash === '#live' || location.hash === '#video' || !location.hash) {
      selectSource(location.hash === '#live');
    }
  }
  window.addEventListener('hashchange', followSourceLink);
  followSourceLink();
  if (!sample) selectSource(false);
  // A deliberate demo action counts once. Autoplay and its loops never count.
  for (const type of ['click', 'input', 'change']) {
    document.addEventListener(type, (event) => {
      if (event.target.closest('.source-choice, .cut-demo, .frame-lab, #try-form, [data-edit-sample]')) window.prismDemoEngaged?.();
    });
  }
  if (handoff) {
    window.prismHandoff.bind(document.querySelectorAll('[data-entry], .nav-download, .footer-cta'), () => workflow, stop);
  }
})();
