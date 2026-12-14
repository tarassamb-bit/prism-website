// English or Ukrainian for the whole site and the app. Load it in <head>, before other scripts.
// The choice made with the switch is kept in localStorage; a first visit picks Ukrainian for Ukraine's time zones or a
// Ukrainian browser. Ukrainian visitors also get /uk.js, whose copy is swapped into the page's text, attributes, dialogs
// and title as they appear. Keys are the English text with spaces collapsed; "{}" in a key stands for a changing value.
(() => {
  'use strict';
  const KEY = 'relio-lang';
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch {}
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const lang = saved === 'uk' || saved === 'en' ? saved
    : /^Europe\/(Kyiv|Kiev|Uzhgorod|Zaporozhye|Simferopol)$/.test(zone) || /^uk\b/i.test(navigator.language) ? 'uk' : 'en';
  document.documentElement.lang = lang;

  /** The English | Українська switch. Choosing the other language saves it and reloads. */
  function switcher() {
    const box = document.createElement('div');
    box.className = 'lang-switch';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', lang === 'uk' ? 'Мова' : 'Language');
    box.translate = false;
    for (const [code, name] of [['en', 'English'], ['uk', 'Українська']]) {
      const button = Object.assign(document.createElement('button'), { type: 'button', textContent: name, lang: code });
      button.setAttribute('aria-pressed', String(code === lang));
      button.addEventListener('click', () => {
        try { localStorage.setItem(KEY, code); } catch {}
        if (code !== lang) location.reload();
      });
      box.append(button);
    }
    return box;
  }

  // Public pages show the switch in the footer, the dashboard in its [data-lang-slot]. The sign-in screen (auth.js) and
  // the app's Settings are drawn later and add their own.
  document.addEventListener('DOMContentLoaded', () => {
    // Legal pages hold both languages: links like /terms#delivery go to the heading in the language shown.
    if (lang === 'uk') for (const el of document.querySelectorAll('[data-anchor]')) {
      document.getElementById(el.dataset.anchor)?.removeAttribute('id');
      el.id = el.dataset.anchor;
      if (location.hash === '#' + el.id) el.scrollIntoView();
    }
    document.querySelector('.footer-bottom, [data-lang-slot]')?.append(switcher());
  });

  let t = (text) => text;
  window.relioI18n = { lang, switcher, t: (text) => t(text) };
  if (lang !== 'uk') return;

  // Text people wrote (project, Short and folder names, channels) is never translated.
  const SKIP = 'script, style, noscript, textarea, code, [translate=no], .p-title, .card-title, .folder-tile strong, .lang-switch';
  const ATTRIBUTES = ['placeholder', 'aria-label', 'alt', 'title'];
  const words = {}, patterns = [];

  const translate = (text) => {
    const [, before, core, after] = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!core || !/[A-Za-z]/.test(core)) return text;
    const key = core.replace(/\s+/g, ' ');
    if (words[key] !== undefined) return before + words[key] + after;
    for (const [pattern, value, short, raw] of patterns) {
      const found = key.match(pattern);
      // A pattern with little fixed text ("{} min") only takes short values, so it never rewrites a sentence.
      if (!found || (short && found.slice(1).some((v) => v.length > 40))) continue;
      // Values are translated too ("Free plan"), except names in quotes or after @, which people wrote.
      return before + value.replace(/\{(\d)\}/g, (m, i) => raw[i - 1] ? found[i] : translate(found[i] ?? '')) + after;
    }
    return text;
  };
  t = translate;

  // What this script wrote, so its own Ukrainian (which can still hold English names) isn't translated again.
  const written = new WeakMap();
  const swapText = (node) => {
    if (written.get(node) === node.data || node.parentElement?.closest(SKIP)) return;
    const next = translate(node.data);
    if (next !== node.data) node.data = next;
    written.set(node, next);
  };
  const swapAttributes = (el) => {
    if (el.closest(SKIP)) return;
    for (const name of ATTRIBUTES) {
      if (!el.hasAttribute(name)) continue;
      const value = el.getAttribute(name), next = translate(value);
      if (next !== value) el.setAttribute(name, next);
    }
  };
  const walk = (root) => {
    if (root.nodeType === Node.TEXT_NODE) return swapText(root);
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    swapAttributes(root);
    for (const el of root.querySelectorAll('[placeholder], [aria-label], [alt], [title]')) swapAttributes(el);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) swapText(node);
  };

  /** Called by uk.js with its copy. Translated text is never a key, so the observer settles after one swap. */
  window.relioI18n.start = (dictionary) => {
    for (const [english, ukrainian] of Object.entries(dictionary)) {
      if (!english.includes('{}')) { words[english] = ukrainian; continue; }
      const source = english.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{\}/g, '(.*?)');
      const fixed = english.replace(/\{\}/g, '').length;
      const raw = [...english.matchAll(/(.?)\{\}/g)].map(([, mark]) => mark === '“' || mark === '@');
      patterns.push([new RegExp(`^${source}$`), ukrainian, fixed < 12, raw, fixed]);
    }
    // The most specific pattern wins.
    patterns.sort((a, b) => b[4] - a[4]);
    walk(document.documentElement);
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'childList') record.addedNodes.forEach(walk);
        else if (record.type === 'characterData') swapText(record.target);
        else swapAttributes(record.target);
      }
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
    const title = document.querySelector('title');
    if (title) new MutationObserver(() => { const next = translate(document.title); if (next !== document.title) document.title = next; })
      .observe(title, { childList: true, characterData: true, subtree: true });
    document.title = translate(document.title);
    for (const name of ['alert', 'confirm', 'prompt']) {
      const native = window[name].bind(window);
      window[name] = (message, ...rest) => native(message == null ? message : translate(String(message)), ...rest);
    }
  };
  // Parser-blocking on purpose: the copy is in place before the page first paints.
  document.write('<script src="/uk.js"><\/script>');
})();
