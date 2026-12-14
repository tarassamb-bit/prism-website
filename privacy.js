// The session recording on/off switch on the privacy page, in both its English and Ukrainian text. A file, not an
// inline script, so the CSP can block inline scripts.
document.addEventListener('DOMContentLoaded', () => {
  const show = () => {
    const on = window.relioReplayConsent?.() === 'yes';
    for (const state of document.querySelectorAll('[data-replay-state]')) state.textContent = state.closest('[lang=uk]') ? (on ? 'увімкнено' : 'вимкнено') : on ? 'on' : 'off';
    for (const toggle of document.querySelectorAll('[data-replay-toggle]')) toggle.textContent = toggle.closest('[lang=uk]') ? (on ? 'Вимкнути' : 'Увімкнути') : on ? 'Turn off' : 'Turn on';
  };
  for (const toggle of document.querySelectorAll('[data-replay-toggle]')) toggle.addEventListener('click', () => { window.relioReplayConsent(window.relioReplayConsent() !== 'yes'); show(); });
  show();
});
