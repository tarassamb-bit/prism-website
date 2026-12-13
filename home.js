(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const phone = matchMedia('(pointer: coarse) and (max-width: 820px)').matches;
  // Phones also count Kyiv's time zone (the Instagram traffic); a computer follows its browser language only.
  const uk = /^(uk|ru)\b/i.test(navigator.language) || (phone && /^Europe\/K(yi|ie)v$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const copy = {
    live: 'Нарізка стрімів Twitch і Kick', title: 'Перетворіть найкращі моменти на', shorts: 'Shorts.',
    intro: 'Оберіть відео або стрім. ШІ знайде цікаві моменти, утримає дію в кадрі й додасть субтитри. Ви вирішуєте, що публікувати.',
    plans: 'Тарифи', free: 'Щомісяця безкоштовно 20 хв відео та 1 година стріму. Картка не потрібна.',
    source: 'Оригінал · 16:9', styles: 'Оберіть стиль субтитрів', highlight: 'Виділення', bold: 'Жирний', minimal: 'Мінімалізм',
    demo: 'Демо · Приклад субтитрів', error: 'Відео недоступне. Ви можете спробувати різні стилі субтитрів.',
    recorded: 'Записане відео', videoTitle: 'Знайдіть момент, яким хочеться поділитися.',
    videoText: 'Оберіть відео тривалістю від трьох хвилин. Укажіть тему, порівняйте варіанти, налаштуйте кадр і збережіть вертикальне відео у форматі MP4.',
    editor: 'Оглянути редактор', streams: 'Twitch і Kick', liveTitle: 'Стрімте далі. Relio збереже найцікавіше.',
    liveText: 'Вставте посилання на канал. Навіть якщо ви закриєте вкладку, Relio відстежуватиме реакції та активність чату й робитиме Shorts. Встигніть завантажити їх до видалення запису.',
    liveLink: 'Спробувати безкоштовно', upgrade: 'Тарифи від 9 € на місяць', offer: 'Більше відео без водяного знака.',
    paid: 'Від 150 хвилин відео та 25 годин стрімів щомісяця.', compare: 'Порівняти тарифи',
    continue: 'Продовжити на комп’ютері', aboutLink: 'Relio працює на комп’ютері. Ми надішлемо посилання для входу. Якщо ви тут уперше, створимо безкоштовний акаунт.',
    email: 'Електронна пошта', send: 'Надіслати посилання', agree: 'Продовжуючи, ви приймаєте', terms: 'Умови користування', and: 'та', privacy: 'Політику конфіденційності',
    success: 'Перевірте пошту на комп’ютері та відкрийте посилання для входу.',
  };
  if (uk) {
    $('#main').lang = 'uk';
    for (const el of document.querySelectorAll('[data-copy]')) el.textContent = copy[el.dataset.copy];
    $('.nav-signin').textContent = 'Увійти';
    document.documentElement.lang = 'uk';
    // Header, footer and the main button. A label followed by an icon keeps its icon.
    const chrome = {
      'Features': 'Можливості', 'How it works': 'Як це працює', 'Pricing': 'Тарифи', 'FAQs': 'Питання', 'Live clipping': 'Нарізка стрімів',
      'Try it free': 'Спробувати безкоштовно', 'Make a Short free': 'Створити Short безкоштовно', 'One long video in. Many Shorts out.': 'Одне довге відео. Багато Shorts.',
      'Product': 'Продукт', 'Support': 'Підтримка', 'Company': 'Компанія', 'Changelog': 'Що нового', 'Download': 'Завантажити',
      'Help & FAQs': 'Допомога', 'Your account': 'Ваш акаунт', 'Send feedback': 'Надіслати відгук', 'Report a bug': 'Повідомити про помилку',
      'About': 'Про нас', 'Terms of Service': 'Умови користування', 'Ordering & delivery': 'Замовлення та доставка', 'Refunds': 'Повернення коштів', 'Privacy': 'Конфіденційність',
    };
    for (const el of document.querySelectorAll('.site-header a, .site-footer a, .site-footer h2, .site-footer p, [data-entry]')) {
      const node = el.firstChild, text = node?.nodeType === Node.TEXT_NODE && chrome[node.textContent.trim()];
      if (text) node.textContent = el.children.length ? `${text} ` : text;
    }
  }

  // This is a fixed example. Use a single decoder for the original and the synchronized 9:16 crop.
  const source = $('#source'), canvas = $('.cut-vertical canvas'), context = canvas.getContext('2d');
  if (!source.canPlayType('video/mp4; codecs="avc1.42E01E"')) source.src = '/assets/wave.webm';
  const play = $('#demo-play'), slider = $('#demo-time'), line = $('#sample-line');
  const phrases = uk ? [['Ще', 'мить'], ['І ось', 'вона'], ['Всередині', 'хвилі']] :
    [['Wait for', 'it'], ['Here it', 'comes'], ['Inside the', 'wave']];
  let last = -1, animation, started = false, finished = false;
  function paint(time) {
    // Measured horizontal positions of the surfer at half-second intervals.
    const centers = [.43,.44,.44,.44,.44,.44,.42,.41,.38,.35,.30,.23];
    const index = Math.min(centers.length - 2, Math.floor(time * 2));
    const center = centers[index] + (centers[index + 1] - centers[index]) * (time * 2 - index);
    if (source.readyState >= 2 && source.videoWidth) {
      const height = source.videoHeight * .92, width = height * 9 / 16;
      context.drawImage(source, source.videoWidth * center - width / 2, source.videoHeight * .04, width, height, 0, 0, canvas.width, canvas.height);
      $('.cut-stage').style.setProperty('--center', center * 100 + '%');
    }
    const next = time < 1.6 ? 0 : time < 3.2 ? 1 : 2;
    if (next !== last) {
      last = next;
      line.firstChild.textContent = phrases[next][0] + ' ';
      line.querySelector('b').textContent = phrases[next][1];
    }
    slider.value = time;
    $('#demo-clock').textContent = '0:0' + Math.floor(time);
  }
  function tick() {
    paint(source.currentTime);
    if (!source.paused) animation = requestAnimationFrame(tick);
  }
  function playback() {
    play.setAttribute('aria-label', source.paused ? (uk ? 'Відтворити демо' : 'Play demo') : (uk ? 'Пауза' : 'Pause demo'));
    play.querySelector('path').setAttribute('d', source.paused ? 'M6 3l14 9-14 9z' : 'M5 4h5v16H5zM14 4h5v16h-5z');
    cancelAnimationFrame(animation);
    if (!source.paused) tick();
  }
  function unavailable() {
    $('#demo-error').hidden = false;
    play.disabled = slider.disabled = true;
    context.clearRect(0, 0, canvas.width, canvas.height);
    $('.cut-stage').style.removeProperty('--center');
    source.removeAttribute('src');
    source.load();
    paint(4.67);
  }
  const toggle = () => {
    if (play.disabled) return;
    if (source.paused) source.play().catch((error) => { if (error.name !== 'AbortError') unavailable(); });
    else source.pause();
  };
  play.addEventListener('click', toggle);
  $('.cut-stage').addEventListener('click', (event) => { if (!event.target.closest('.cut-transport')) toggle(); });
  source.addEventListener('playing', () => {
    if (!started) window.prismTrack?.('demo_started');
    started = true;
    playback();
  });
  source.addEventListener('pause', playback);
  source.addEventListener('ended', () => {
    if (!finished) window.prismTrack?.('demo_finished');
    finished = true;
    playback();
  });
  source.addEventListener('error', unavailable, { once: true });
  source.addEventListener('seeked', () => paint(source.currentTime));
  slider.addEventListener('input', () => {
    source.pause();
    const time = Number(slider.value);
    if (source.readyState) source.currentTime = time;
    else {
      source.addEventListener('loadedmetadata', () => { source.currentTime = Number(slider.value); }, { once: true });
      source.preload = 'auto';
    }
  });
  paint(4.67);
  playback();
  const styles = document.querySelectorAll('[data-style]');
  for (const button of styles) button.addEventListener('click', () => {
    line.className = button.dataset.style;
    for (const item of styles) item.setAttribute('aria-pressed', String(item === button));
  });

  // Signed-in visitors keep the normal app links. Only mount Turnstile on an explicit request.
  const entry = $('[data-entry]'), live = $('[data-live-entry]');
  if (entry.pathname === '/app/') { live.href = '/app/live/new'; return; }
  if (!phone) return;
  const dialog = $('#handoff'), form = $('#handoff-form'), submit = form.querySelector('button');
  let human;
  for (const link of [entry, live, $('.nav-download'), $('.footer-cta')]) {
    if (link !== live) link.firstChild.textContent = uk ? 'На комп’ютер ' : 'Email me a link ';
    link.addEventListener('click', (event) => {
      event.preventDefault();
      source.pause();
      dialog.showModal();
      human ??= window.prismTurnstile?.mount($('#human'));
    });
  }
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
