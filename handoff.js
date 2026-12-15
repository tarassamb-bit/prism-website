// Both pages use the same two fixed Supabase redirects. Only load Turnstile when the visitor opens the form.
window.prismHandoff = (() => {
  const enabled = matchMedia('(pointer: coarse) and (max-width: 820px)').matches;
  const uk = document.documentElement.lang === 'uk';
  const copy = {
    aboutLink: 'Relio працює на комп’ютері. Ми надішлемо посилання для входу. Якщо ви тут уперше, створимо безкоштовний акаунт.',
    email: 'Електронна пошта', send: 'Надіслати посилання', agree: 'Продовжуючи, ви приймаєте', terms: 'Умови користування', and: 'та', privacy: 'Політику конфіденційності',
    success: 'Перевірте пошту на комп’ютері та відкрийте посилання для входу.',
    again: 'Вказати іншу адресу',
  };
  const paths = { video: '/app/create', live: '/app/live/new' };
  function bind(links, selectedWorkflow, pause) {
    if (!enabled) return;
    document.body.insertAdjacentHTML('beforeend', `<dialog id="handoff" aria-labelledby="handoff-title">
      <button id="close-handoff" aria-label="Close">×</button>
      <h2 id="handoff-title">Continue on your computer</h2>
      <form id="handoff-form">
        <p data-copy="aboutLink">Relio runs on a computer. We’ll email a sign-in link and create a free account if you’re new.</p>
        <label><span data-copy="email">Email address</span><input type="email" name="email" autocomplete="email" required></label>
        <div id="human"></div>
        <p id="handoff-error" role="alert"></p>
        <button class="button button-primary" type="submit" data-copy="send">Email me a link</button>
        <p class="terms"><span data-copy="agree">By continuing, you agree to our</span> <a href="/terms" data-copy="terms">Terms</a> <span data-copy="and">and</span> <a href="/privacy" data-copy="privacy">Privacy Policy</a>.</p>
      </form>
      <p id="handoff-sent" role="status" hidden data-copy="success">Check your inbox on your computer and open the link to sign in.</p>
      <button id="handoff-again" class="text-link" hidden data-copy="again">Use another email</button>
    </dialog>`);
    const dialog = document.querySelector('#handoff');
    const $ = (selector) => dialog.querySelector(selector);
    if (uk) {
      for (const el of dialog.querySelectorAll('[data-copy]')) el.textContent = copy[el.dataset.copy];
      $('#close-handoff').setAttribute('aria-label', 'Закрити');
    }
    const form = $('#handoff-form'), submit = form.querySelector('button'), again = $('#handoff-again');
    const label = uk ? copy.send : 'Email me a link';
    let human, workflow, sent;
    function showForm() {
      form.hidden = sent === workflow;
      $('#handoff-sent').hidden = again.hidden = !form.hidden;
      $('#handoff-error').textContent = '';
    }
    for (const link of links) {
      link.firstChild.textContent = label + ' ';
      link.setAttribute('aria-haspopup', 'dialog');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        pause();
        workflow = selectedWorkflow() === 'live' ? 'live' : 'video';
        $('#handoff-title').textContent = workflow === 'live'
          ? (uk ? 'Нарізайте стріми на комп’ютері' : 'Clip a live stream on your computer')
          : (uk ? 'Створюйте Shorts на комп’ютері' : 'Make Shorts on your computer');
        showForm();
        dialog.showModal();
        human ??= window.prismTurnstile?.mount($('#human'));
      });
    }
    again.addEventListener('click', () => {
      sent = null;
      showForm();
      form.elements.email.select();
    });
    $('#close-handoff').addEventListener('click', () => dialog.close());
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled || form.hidden) return;
      const requested = workflow, email = form.elements.email.value.trim();
      form.elements.email.readOnly = submit.disabled = true;
      submit.textContent = uk ? 'Надсилаємо…' : 'Sending…';
      $('#handoff-error').textContent = '';
      try {
        if (!human || !window.prismDb) throw new Error(uk ? 'Перезавантажте сторінку.' : 'Reload the page and try again.');
        const turnstile = await human.token();
        const { error } = await window.prismDb.auth.signInWithOtp({
          email, options: { shouldCreateUser: true, emailRedirectTo: 'https://relioclips.com' + paths[requested] + '?from=phone', data: { turnstile } },
        });
        if (error) throw error;
        sent = requested;
        showForm();
        window.prismTrack?.('demo_email_sent', { workflow: requested });
      } catch (error) {
        if (requested === workflow) $('#handoff-error').textContent = error.message || (uk ? 'Спробуйте ще раз.' : 'Please try again.');
      } finally {
        human?.reset();
        form.elements.email.readOnly = submit.disabled = false;
        submit.textContent = label;
      }
    });
  }
  return { enabled, bind };
})();
