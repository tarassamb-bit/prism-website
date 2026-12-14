(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const phone = matchMedia('(pointer: coarse) and (max-width: 820px)').matches;
  // site.js picks the language (footer choice, else Ukraine's time zones or a Ukrainian browser).
  const uk = document.documentElement.lang === 'uk';
  const copy = {
    videos: 'Відео', liveChoice: 'Стріми', liveSample: 'Приклад стріму',
    reaction1: 'Ось зараз…', reaction2: 'Оце хвиля!', reaction3: 'Зробіть кліп!',
    title: 'З довгих відео', into: 'у',
    intro: 'ШІ Relio знаходить цікаві моменти у відео, утримує дію в кадрі й додає субтитри.',
    free: '20 хвилин щомісяця безкоштовно. Картка не потрібна.',
    styles: 'Стиль субтитрів', highlight: 'Виділення', bold: 'Жирний', minimal: 'Мінімалізм',
    demo: 'Автор відео —', follow: 'Стежити', error: 'Відео недоступне. Ви можете спробувати різні стилі субтитрів.',
    preview: 'Переглянути кліп', editorTitle: 'Ваш кліп', close: 'Закрити',
    editTitle: 'Змонтуйте', editEmphasis: 'по-своєму.',
    editHint: 'Перетягніть рамку для ручного кадрування. Введіть текст і виберіть стиль субтитрів.',
    position: 'Положення вертикального кадру', caption: 'Текст субтитрів', reset: 'Скинути',
    offer: 'Більше часу', rate: 'від 9 € на місяць',
    paid: '150 хвилин відео, 25 годин стрімів та експорт без водяного знака.', compare: 'Порівняти тарифи',
    continue: 'Продовжити на комп’ютері', aboutLink: 'Relio працює на комп’ютері. Ми надішлемо посилання для входу. Якщо ви тут уперше, створимо безкоштовний акаунт.',
    email: 'Електронна пошта', send: 'Надіслати посилання', agree: 'Продовжуючи, ви приймаєте', terms: 'Умови користування', and: 'та', privacy: 'Політику конфіденційності',
    success: 'Перевірте пошту на комп’ютері та відкрийте посилання для входу.',
  };
  if (uk) {
    $('#main').lang = 'uk';
    for (const el of document.querySelectorAll('[data-copy]')) el.textContent = copy[el.dataset.copy];
    document.documentElement.lang = 'uk';
  }

  // This is a fixed example. Use a single decoder for the original and the synchronized 9:16 crop.
  const source = $('#source'), canvas = $('.cut-vertical canvas'), context = canvas.getContext('2d');
  const frame = $('#demo-frame');
  source.muted = true;
  if (!source.canPlayType('video/mp4; codecs="avc1.64001F"')) source.src = '/assets/wave.webm?v=2';
  const play = $('#demo-play'), slider = $('#demo-time'), line = $('#sample-line');
  const chat = $('.stream-chat');
  if (uk) {
    $('.demo-styles').title = copy.styles;
    slider.setAttribute('aria-label', 'Позиція відео');
    $('.source-choice').setAttribute('aria-label', 'Джерело відео');
  }
  const phrases = uk ? [['Ще', 'мить'], ['І ось', 'вона'], ['Всередині', 'хвилі']] :
    [['Wait for', 'it'], ['Here it', 'comes'], ['Inside the', 'wave']];
  let last = -1, animation, started = false, finished = false, previousTime = 0, stepping = false, origin = 0;
  function paint(time) {
    // Measured horizontal positions of the surfer at half-second intervals.
    const centers = [.43,.44,.44,.44,.44,.44,.42,.41,.38,.35,.30,.23];
    const index = Math.min(centers.length - 2, Math.floor(time * 2));
    const center = centers[index] + (centers[index + 1] - centers[index]) * (time * 2 - index);
    if (source.readyState >= 2 && source.videoWidth) {
      // WebKit can overlay a native play button on the paused decoder during frame stepping.
      if (stepping || !frame.hidden) {
        frame.getContext('2d').drawImage(source, 0, 0, frame.width, frame.height);
        frame.hidden = false;
      }
      const height = source.videoHeight * .92, width = height * 9 / 16;
      context.drawImage(source, source.videoWidth * center - width / 2, source.videoHeight * .04, width, height, 0, 0, canvas.width, canvas.height);
      $('.cut-stage').style.setProperty('--center', center * 100 + '%');
    }
    const next = time < 1.6 ? 0 : time < 3.2 ? 1 : 2;
    if (next !== last) {
      last = next;
      chat.dataset.phase = next;
      line.firstChild.textContent = phrases[next][0] + ' ';
      line.querySelector('b').textContent = phrases[next][1];
    }
    slider.value = time;
    $('#demo-clock').textContent = '0:0' + Math.floor(time);
  }
  function tick() {
    const time = source.currentTime;
    // Looping video wraps to zero without firing "ended". Scrubbing pauses playback.
    if (!finished && previousTime > source.duration - 0.5 && time < 0.5) {
      window.prismTrack?.('demo_finished');
      finished = true;
    }
    previousTime = time;
    paint(time);
    if (!source.paused) animation = requestAnimationFrame(tick);
  }
  function playback() {
    const on = stepping || !source.paused;
    play.setAttribute('aria-label', on ? (uk ? 'Пауза' : 'Pause demo') : (uk ? 'Відтворити демо' : 'Play demo'));
    play.querySelector('path').setAttribute('d', on ? 'M5 4h5v16H5zM14 4h5v16h-5z' : 'M6 3l14 9-14 9z');
    cancelAnimationFrame(animation);
    if (!source.paused) tick();
  }
  // Keep the five-second silent preview moving when native autoplay is unavailable.
  function step() {
    if (!stepping) return;
    const time = ((performance.now() - origin) / 1000) % source.duration;
    if (!finished && time < previousTime) {
      window.prismTrack?.('demo_finished');
      finished = true;
    }
    previousTime = time;
    source.currentTime = time;
  }
  function startStepping() {
    stepping = true;
    origin = performance.now() - source.currentTime * 1000;
    previousTime = source.currentTime;
    if (!started) window.prismTrack?.('demo_started');
    started = true;
    playback();
    if (source.readyState) { if (!source.seeking) step(); }
    else source.addEventListener('loadedmetadata', step, { once: true });
  }
  function stop() {
    stepping = false;
    source.pause();
    playback();
  }
  function unavailable() {
    stepping = false;
    frame.hidden = true;
    $('#demo-error').hidden = false;
    play.disabled = slider.disabled = true;
    context.clearRect(0, 0, canvas.width, canvas.height);
    $('.cut-stage').style.removeProperty('--center');
    source.removeAttribute('src');
    source.load();
    paint(Number(slider.defaultValue));
  }
  function startDemo() {
    source.play().catch((error) => {
      if (error.name === 'NotAllowedError') startStepping();
      else if (error.name !== 'AbortError') unavailable();
    });
  }
  const toggle = () => {
    if (play.disabled) return;
    if (stepping || !source.paused) stop();
    else startDemo();
  };
  play.addEventListener('click', toggle);
  $('.cut-stage').addEventListener('click', (event) => { if (!event.target.closest('.cut-transport')) toggle(); });
  source.addEventListener('playing', () => {
    stepping = false;
    frame.hidden = true;
    if (!started) window.prismTrack?.('demo_started');
    started = true;
    playback();
  });
  source.addEventListener('pause', () => {
    previousTime = 0;
    playback();
  });
  source.addEventListener('error', unavailable, { once: true });
  source.addEventListener('seeked', () => {
    paint(source.currentTime);
    if (stepping) requestAnimationFrame(step);
  });
  slider.addEventListener('input', () => {
    stop();
    const time = Number(slider.value);
    if (source.readyState) source.currentTime = time;
    else {
      source.addEventListener('loadedmetadata', () => { source.currentTime = Number(slider.value); }, { once: true });
      source.preload = 'auto';
    }
  });
  paint(Number(slider.defaultValue));
  playback();
  if (source.paused) startDemo();
  const style = $('#demo-style');
  style.addEventListener('change', () => { line.className = style.value; });

  // Signed-in visitors keep the normal app links. Only mount Turnstile on an explicit request.
  const entry = $('[data-entry]');
  const signedIn = entry.pathname === '/app/';
  const handoff = phone && !signedIn;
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
    href: entry.getAttribute('href'),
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
  function selectSource(isLive) {
    const mode = isLive ? streams : videos;
    choices.forEach(button => button.setAttribute('aria-pressed', String(button.id === (isLive ? 'live' : 'video'))));
    title.textContent = mode.title;
    $('.home-hero').classList.toggle('is-live', isLive);
    intro.textContent = mode.intro;
    free.textContent = mode.free;
    entry.href = mode.href;
    if (!handoff) entry.firstChild.textContent = mode.label;
  }
  for (const button of choices) {
    button.addEventListener('click', () => {
      selectSource(button.id === 'live');
      history.replaceState(null, '', location.pathname + location.search);
    });
  }
  function followSourceLink() {
    if (location.hash === '#live' || location.hash === '#video' || !location.hash) {
      selectSource(location.hash === '#live');
    }
  }
  window.addEventListener('hashchange', followSourceLink);
  followSourceLink();
  if (!handoff) return;
  const dialog = $('#handoff'), form = $('#handoff-form'), submit = form.querySelector('button');
  let human;
  entry.firstChild.textContent = uk ? 'Отримати посилання ' : 'Email me a link ';
  entry.addEventListener('click', (event) => {
    event.preventDefault();
    stop();
    dialog.showModal();
    human ??= window.prismTurnstile?.mount($('#human'));
  });
  $('#close-handoff').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled || form.hidden) return;
    submit.disabled = true;
    submit.textContent = uk ? 'Надсилаємо…' : 'Sending…';
    $('#handoff-error').textContent = '';
    try {
      if (!human || !window.prismDb) throw new Error(uk ? 'Перезавантажте сторінку.' : 'Reload the page and try again.');
      const turnstile = await human.token();
      const { error } = await window.prismDb.auth.signInWithOtp({
        email: form.elements.email.value.trim(),
        options: { shouldCreateUser: true, emailRedirectTo: 'https://relioclips.com/app/?from=phone', data: { turnstile } },
      });
      if (error) throw error;
      form.hidden = true;
      $('#handoff-sent').hidden = false;
      window.prismTrack?.('demo_email_sent');
    } catch (error) {
      $('#handoff-error').textContent = error.message || (uk ? 'Спробуйте ще раз.' : 'Please try again.');
      human?.reset();
    } finally {
      submit.disabled = false;
      submit.textContent = uk ? copy.send : 'Email me a link';
    }
  });
})();
