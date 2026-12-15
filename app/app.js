// Relio in the browser: projects, Shorts, the editor and export. The screens follow the macOS app's flows; the engine is in ./engine.
import { GeminiError, StageFailure, ShortMakerError } from './engine/gemini.js';
import { openSource, thumbnail, frameImage, letterbox } from './engine/media.js';
import * as Shorts from './engine/shortmaker.js';
import * as Framing from './engine/framing.js';
import * as Selection from './engine/selection.js';
import { render, preview, exportSettings, drawFrame, layoutAt } from './engine/render.js';
import { STYLE_TITLES, STYLE_DETAILS, VIDEO_TYPE_TITLES, VIDEO_TYPE_DETAILS, REGION_TITLES, EXPORT_QUALITIES, CAPTION_STYLES, VIDEO_TYPES } from './engine/models.js';
import { stylePreview } from './engine/captions.js';
import { mountPlayer, unmountPlayer } from './player.js';
import * as store from './store.js';
import { hintFor, TOUR_STEPS } from './tour.js';
import { autoSettings, clipRange, quoteAnalysis, minuteLabel } from './create.js';
import { deadline, remainingText } from './retention.js';
import { addSample, estimateLeft } from './eta.js';
import { configureSync, requestSync, syncStatus, onSyncStatus } from './sync.js';
import { uploadVideo, downloadVideo, removeVideos, removeAllVideos, cloudUsage, CloudVideoError } from './cloudvideo.js';
import { mountLive, mountLiveHome, unmountLive } from './live/live.js';
import { mountMakeVideo, unmountMakeVideo } from './makeavideo.js';
// Dates in the page's language for Ukrainian; English keeps the browser's own format.
const LOCALE = globalThis.document?.documentElement.lang === 'uk' ? 'uk' : undefined;

const $ = (selector, root = document) => root.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const uuid = () => crypto.randomUUID();
const clock = (seconds) => {
  const total = Math.round(seconds), m = Math.floor(total / 60), s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
};
const db = () => window.prismDb;
const userId = () => state.session?.user?.id ?? null;
/** This browser can hold several accounts' projects; only the signed-in account's (and ones saved before accounts, which the first sync claims) show. */
const isMine = (item) => userId() !== null && (!item.owner || item.owner === userId());

const state = {
  session: null,
  projects: [],
  project: null,
  selectedId: null,
  sources: new Map(),
  undo: [],
  previewToken: 0,
  task: null,
  dialog: null,
  usage: null,
};

// MARK: Sign-in and usage

// Plans: Free exports 720p with the watermark; a paid plan exports up to 4K without it. While plans are off, or the plan
// couldn't be read, nobody is limited to 720p and the watermark stays.
const paidPlan = () => PLANS_ON && !!state.plan && state.plan.tier !== 'free';
const freePlan = () => PLANS_ON && state.plan?.tier === 'free';

async function accessToken() {
  return (await db()?.auth.getSession())?.data.session?.access_token ?? null;
}

/** Background work must never borrow the next account's session. */
function accountToken(account = userId()) {
  return async () => {
    const session = (await db()?.auth.getSession())?.data.session;
    if (!account || userId() !== account || session?.user?.id !== account) throw new DOMException('The signed-in account changed.', 'AbortError');
    return session.access_token;
  };
}

// Plans and checkout are live everywhere (WayForPay, api/pay.js).
const PLANS_ON = true;

async function refreshUsage() {
  if (!state.session) return;
  const account = userId();
  const [{ data, error }, plan, live, subs] = await Promise.all([db().rpc('my_usage'), PLANS_ON ? db().rpc('my_plan') : { error: true },
    PLANS_ON ? db().rpc('my_live_limits') : { error: true },
    PLANS_ON ? db().from('subscriptions').select('price_id, status, next_billed_at, scheduled_change').in('status', ['active', 'trialing', 'past_due']) : { error: true }]);
  if (userId() !== account) return;
  state.usage = !error && data?.[0] ? { used: data[0].used, allowance: data[0].allowance } : null;
  // The plan and its limits (Free without a paid plan). The subscription itself gives the name and renewal date, so the
  // plan still shows where the database doesn't know plans yet (limits then come from the pricing page's list).
  const tiers = window.PRISM_TIERS ?? [];
  const sub = !subs.error ? (subs.data ?? []).map((s) => ({ ...s, tier: tiers.find((t) => t.priceId === s.price_id) }))
    .filter((s) => s.tier).sort((a, b) => tiers.indexOf(b.tier) - tiers.indexOf(a.tier))[0] : null;
  const limits = !plan.error && plan.data?.[0] ? plan.data[0] : null;
  const known = limits ?? (sub ? { name: sub.tier.name, tier: 'paid' } : !subs.error ? { name: 'Free', tier: 'free' } : null);
  state.plan = known && { ...known, sub, features: (known.tier === 'free' ? window.PRISM_FREE : tiers.find((t) => t.name === known.name))?.features ?? [] };
  // An active, unmapped price can look like Free to the limits RPC. Cleanup protects those accounts.
  const active = !subs.error && subs.data?.length;
  state.retentionTier = active && limits?.tier === 'free' ? null : limits?.tier ?? sub?.tier.id ?? null;
  updateExpiry();
  state.live = !live.error && live.data?.[0] ? live.data[0] : null;
  renderUsage();
}

function renderUsage() {
  const upgrade = $('#upgrade-button');
  if (upgrade) upgrade.hidden = !freePlan();
  const badge = $('#usage-badge');
  if (!badge) return;
  badge.textContent = state.usage ? `${Math.ceil(state.usage.used)} of ${Math.floor(state.usage.allowance)} min used` : '';
}

// MARK: Routes: every screen has its own address, so reload, Back and shared links all work

/** A custom analytics event (see /analytics.js). Only counts and buckets go in `data`, never titles or anything a person wrote. */
const track = (name, data) => window.prismTrack?.(name, data);
// Capture the intent before routing replaces /create with /create/choose-video.
const handoffPath = new URLSearchParams(location.search).get('from') === 'phone' ? location.pathname.replace(/\/$/, '') : null;
let handoffPending = handoffPath === '/app/live/new' ? 'live' : ['/app/create', '/app'].includes(handoffPath) ? 'video' : null;
function recordHandoff() {
  if (!state.session || !handoffPending) return;
  const workflow = handoffPending;
  handoffPending = null;
  const url = new URL(location.href);
  if (handoffPath === '/app' && /^\/app\/?$/.test(url.pathname)) url.pathname = '/app/create';
  url.searchParams.delete('from');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  if (!matchMedia('(pointer: coarse) and (max-width: 820px)').matches) track('handoff_arrived', { workflow });
}
const lengthBucket = (minutes) => minutes < 10 ? '<10 min' : minutes < 30 ? '10–30 min' : minutes < 60 ? '30–60 min' : '60+ min';

const slug = (name) => name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';
/** Projects and folders are named by their title plus the start of their id, so two with the same name still have different addresses. */
const projectPath = (project) => `/app/project/${encodeURIComponent(slug(project.title))}-${project.id.slice(0, 8)}`;
const folderPath = (folder) => `/app/folder/${encodeURIComponent(slug(folder.name))}-${folder.id.slice(0, 8)}`;

const CREATE_STEPS = ['choose-video', 'settings', 'captions', 'content-type'];

let routing = false;
/** Puts the screen's address in the browser's bar. Moving between screens adds a history entry; `replace` rewrites the current one. */
function setUrl(path, replace = false) {
  state.path = path;
  if (routing || location.pathname === path) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
}

/** Shows whatever the address names; an address that names nothing shows Home. */
async function route() {
  routing = true;
  try {
    const [first, second, third] = location.pathname.replace(/^\/app\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
    const idOf = (part) => part?.split('-').at(-1) ?? '';
    if (first === 'create') {
      const step = Math.max(1, CREATE_STEPS.indexOf(second) + 1);
      // With a video already chosen the steps can be walked with Back and Forward; otherwise start at the first.
      if (state.create?.project) { state.create.step = step; if (step > 2) state.create.custom = true; setScreen('create'); renderCreate(); }
      else startCreate();
    } else if (first === 'settings') await showSettings(second);
    else if (first === 'makeavideo') showMakeVideo();
    else if (first === 'live') showLive(second === 'new' ? null : second === 'kick' && third ? `kick/${third}` : second);
    else if (first === 'games') { if (state.task?.project) await showGames(); else await showHome(); }
    else if (first === 'folder' && second) {
      const folder = (await store.listFolders()).filter(isMine).find((f) => f.id.startsWith(idOf(second)));
      await showHome(folder ? { folderId: folder.id } : null);
    } else if (first === 'project' && second) {
      const project = (await store.listProjects()).filter(isMine).find((p) => p.id.startsWith(idOf(second)));
      if (project) await openProject(project.id, third); else await showHome();
    } else await showHome();
  } finally { routing = false; }
  // The address as the screen itself spells it (a short link or an old name becomes the proper one).
  if (state.path && location.pathname !== state.path) history.replaceState(null, '', state.path);
}
// Back from WayForPay's payment page (api/pay.js adds ?payment= and the order): say how it went, once. While WayForPay is
// still confirming, the app asks again every few seconds for two minutes, so nobody has to refresh.
const PAYMENT_TEXT = {
  done: ['Payment received', 'Thank you! Your purchase is active now.'],
  failed: ['The payment didn’t go through', 'Nothing was charged. Try again, or use another card.'],
  pending: ['Confirming your payment…', 'WayForPay is still confirming it. This usually takes under a minute; you can keep using Relio.'],
  late: ['Still confirming', 'WayForPay hasn’t confirmed it yet. It will show here on its own, at the latest within a day. Please don’t pay again in the meantime.'],
};
async function paymentNotice() {
  const query = new URLSearchParams(location.search);
  const result = query.get('payment'), order = query.get('order');
  if (!result) return;
  history.replaceState(null, '', location.pathname);
  const show = (key) => showError(...(PAYMENT_TEXT[key] ?? PAYMENT_TEXT.pending));
  show(result);
  if (result !== 'pending' || !order) return;
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const response = await fetch(`/api/pay?action=status&order=${encodeURIComponent(order)}`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}` } }).catch(() => null);
    const payment = (await response?.json().catch(() => null))?.payment;
    if (payment === 'done' || payment === 'failed') {
      await refreshUsage();
      if (state.screen === 'settings') showSettings(state.settingsTab);
      return show(payment);
    }
  }
  show('late');
}

window.addEventListener('popstate', async () => {
  // The browser's Back button leaves the screen too: stay put unless the person stops the task.
  if (state.task && !(await confirmStop())) return history.pushState(null, '', state.path);
  route();
});

// MARK: Boot and the app shell (sidebar, title bar and sign-in card, as in the macOS app)

const SCREEN_TITLES = { home: 'Home', create: 'Create Shorts', live: 'Live clipping', makeavideo: 'Make a video', settings: 'Settings', games: 'Play while you wait' };

/** A login saved in this browser can outlive its session on the server (a password change ends every session): ask the
 * server, and if it says the session is gone, sign out here. Offline or a server error keeps the login. */
async function checkSessionAlive() {
  if (!state.session) return;
  const { error } = await db().auth.getUser().catch((e) => ({ error: e }));
  if (error && (error.status === 401 || error.status === 403 || /session missing|session_not_found|sub claim/i.test(error.message ?? ''))) {
    await db().auth.signOut({ scope: 'local' }).catch(() => {});
  }
}

/** Account changes can arrive from another tab while an editor or AI request is open. */
function setSession(session) {
  const changedAccount = userId() !== (session?.user?.id ?? null);
  state.session = session;
  if (!changedAccount) return false;
  uploadController?.abort();
  lastDownload = null;
  videoBlock = null;
  uploadProblem = null;
  if (state.task) {
    state.task.cancelled = true;
    state.task.controller.abort();
    endTask(state.task);
  }
  closeGames();
  closeDialog();
  unmountPlayer();
  state.previewToken++;
  state.project = null;
  state.create = null;
  state.selectedId = null;
  state.undo = [];
  state.projects = [];
  state.folders = [];
  state.usage = null;
  state.plan = null;
  state.live = null;
  state.retentionTier = null;
  for (const source of state.sources.values()) source.input.dispose();
  state.sources.clear();
  $('#app')?.replaceChildren();
  renderUsage();
  return true;
}

async function boot() {
  if (!('VideoDecoder' in window && 'VideoEncoder' in window && 'OffscreenCanvas' in window)) {
    $('#app').innerHTML = `<section class="card auth"><h1>Open Relio in another browser</h1>
      <p class="muted">Relio reads and renders video in your browser with WebCodecs, which this browser doesn’t have. Use a current Chrome, Edge, Safari or Firefox.</p></section>`;
    return;
  }
  configureSync({
    db, userId,
    ensureHashes,
    // Something arrived from another device: Home shows it at once.
    onUpdated: () => { if (state.screen === 'home') showHome(state.homeView); },
    // With the projects in step, deleted projects' videos are removed from storage and new videos go up.
    afterSync: () => { removePendingVideos(); uploadPending(); },
  });
  applyTheme(savedTheme());
  if (!db()) {
    await route();
    return renderGate('Sign-in is unavailable right now. Check your connection and reload.');
  }
  state.session = (await db().auth.getSession()).data.session;
  checkSessionAlive();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSessionAlive(); });
  db().auth.onAuthStateChange((_event, session) => {
    const changedAccount = setSession(session);
    renderGate();
    // Leave the auth callback before making another Supabase request.
    if (changedAccount) setTimeout(() => { route(); if (state.session) { refreshUsage(); requestSync(0); } }, 0);
  });
  // Captions draw on canvas, which never waits for a font: load the Latin and Cyrillic caption faces first.
  await Promise.all([document.fonts.load('800 66px "Relio Captions"', 'Aa Яя ĄŁ'), document.fonts.load('500 46px Sora')]).catch(() => {});
  renderGate();
  await route();
  await refreshUsage();
  if (state.session) { paymentNotice(); if (state.screen === 'settings') showSettings(state.settingsTab); }
  if (state.session) requestSync(0);
}

function setScreen(screen) {
  if (state.screen === 'live' && screen !== 'live') unmountLive();
  if (state.screen === 'makeavideo' && screen !== 'makeavideo') unmountMakeVideo();
  state.screen = screen;
  $('.shell').dataset.view = screen;
  const title = screen === 'editor' ? (state.project?.title ?? 'Editor') : SCREEN_TITLES[screen];
  const heading = $('#screen-title');
  if (screen === 'editor') {
    // The project's name is the title: edit it in place.
    if (!heading.querySelector('input')) heading.innerHTML = '<input id="title" class="title-input" aria-label="Project name">';
    heading.querySelector('input').value = state.project?.title ?? '';
  } else heading.textContent = title;
  $('#export-button').hidden = screen !== 'editor';
  document.title = `${title} · Relio Clips`;
  // The editor keeps only what editing needs, so the theme switch lives on the other screens.
  $('.theme-toggle').hidden = screen === 'editor';
  for (const button of document.querySelectorAll('.side-button')) {
    // Making Shorts starts from Home (Start creating), so Home stays lit while doing it.
    button.classList.toggle('selected', button.dataset.screen === (screen === 'create' ? 'home' : screen));
  }
}

function savedTheme() {
  try { return localStorage.getItem('prism-theme'); } catch { return null; }
}
/** Switches theme as one short crossfade of a snapshot, so the page never repaints piece by piece; plain switch where that isn't supported. */
function switchTheme(theme) {
  const change = () => applyTheme(theme);
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(change);
  else change();
}

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  try { if (theme) localStorage.setItem('prism-theme', theme); } catch { /* the choice just isn't remembered */ }
  const dark = (theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) === 'dark';
  $('#theme-dark')?.setAttribute('aria-pressed', String(dark));
  $('#theme-light')?.setAttribute('aria-pressed', String(!dark));
}

const bytes = (value) => (value >= 1e9 ? `${Number((value / 1e9).toFixed(1))} GB` : value >= 1e6 ? `${Math.round(value / 1e6)} MB`
  : value > 0 ? `${Math.max(1, Math.round(value / 1e3))} KB` : '0 MB');

/** While nobody is signed in, the full-screen sign-in screen (/auth.js) covers the whole app. */
function renderGate(message = '') {
  const gate = $('#gate');
  const open = !state.session;
  $('.shell').inert = open;
  gate.hidden = !open;
  if (!open) { gate.innerHTML = ''; recordHandoff(); return; }
  if (gate.querySelector('.auth') && !message) return;
  gate.innerHTML = '';
  const screen = window.prismAuth.mount(gate, {
    db: db(), mode: new URLSearchParams(location.search).get('mode') === 'signup' ? 'signup' : 'signin',
    redirectTo: location.origin + (handoffPending === 'live' ? '/app/live/new' : handoffPending === 'video' ? '/app/create' : '/app/'),
    onSignedIn: async () => {
      state.session = (await db().auth.getSession()).data.session;
      // Signing out happens in Settings, so the address still says /app/settings: start at Home instead. Shared project/folder links are kept.
      if (!/^\/app\/(project|folder|live|create|makeavideo)(?:\/|$)/.test(location.pathname)) { history.replaceState(null, '', '/app/'); await route(); }
      renderGate();
      refreshUsage();
    },
  });
  if (message) gate.querySelector('.auth-status').textContent = message;
  return screen;
}

// MARK: Home (projects and folders), as in the macOS app

const dateText = (iso) => {
  const d = new Date(iso);
  const uk = document.documentElement.lang === 'uk';
  if (!Number.isFinite(d.getTime())) return uk ? 'Дату не вказано' : 'Date unavailable';
  return `${d.toLocaleDateString(uk ? 'uk' : 'en-GB', { day: 'numeric', month: 'short' })} ${uk ? 'о' : 'at'} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const folderIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>';

// Update the cards without replacing focused controls. The exact local deadline stays visible even on the last day.
function updateExpiry() {
  const warning = $('#expiry-warning');
  if (state.screen !== 'home' || !warning) return;
  const now = Date.now(), uk = LOCALE === 'uk';
  const upcoming = state.projects.filter(p => !p.trashed).map(p => ({ p, at: deadline(p, state.retentionTier) }))
    .filter(({ at }) => at !== null && at <= now + 2 * 86_400_000).sort((a, b) => a.at - b.at);
  const byId = new Map(upcoming.map(({ p, at }) => [p.id, at]));
  const label = (at) => remainingText(at, now, uk) + (at > now ? ' · ' : uk ? ' з ' : ' since ') + dateText(at);
  for (const el of document.querySelectorAll('[data-expiry]')) {
    const at = byId.get(el.dataset.expiry);
    el.hidden = at === undefined;
    if (at !== undefined) {
      el.dateTime = new Date(at).toISOString();
      const text = label(at);
      if (el.textContent !== text) el.textContent = text;
    }
  }
  warning.hidden = !upcoming.length;
  if (!upcoming.length) return;
  const { p, at } = upcoming[0];
  const lead = uk ? `«${p.title}»` : `“${p.title}”`;
  const pending = upcoming.slice(1).filter(item => item.at <= now).length;
  const soon = upcoming.length - pending - 1;
  const more = [
    pending && (uk ? `Інші проєкти в черзі на видалення — ${pending}.` : `${pending} more pending deletion.`),
    soon && (uk ? `Упродовж 48 годин спливе строк зберігання ще ${soon}.` : `${soon} more expiring within 48 hours.`),
  ].filter(Boolean);
  const action = uk ? 'Змонтуйте або експортуйте кліпи, щоб поновити строк зберігання.' : 'Edit or export your Shorts to restart the timer.';
  const text = [`${lead} · ${label(at)}.`, ...more, action].join(' ');
  if (warning.textContent !== text) warning.textContent = text;
}
setInterval(() => { if (!document.hidden) updateExpiry(); }, 15_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateExpiry(); });

// First sign-in: a welcome, then a guided tour through the first project. Hints point at the real buttons, one at a time,
// and follow the person's own steps: Start creating, the video, the settings, the wait, the first Shorts and Export. The
// early hints come from where the person is; only the last ones need a saved stage ('on' -> 'edit' -> 'export' -> 'done').
const tourKey = () => `relio.tour.${userId()}`;
const tourStage = () => { try { return localStorage.getItem(tourKey()); } catch { return null; } };
function setTourStage(stage) { try { localStorage.setItem(tourKey(), stage); } catch { /* storage blocked: the tour ends with this page */ } tourHint(); }

/** The hint for this moment (see tour.js), with what its button does. Null when there is none. */
function currentHint() {
  const hint = hintFor({ stage: tourStage(), dialog: Boolean(state.dialog), screen: state.screen, running: Boolean(state.task?.project),
    // An error on the create screen must stay readable: no bubble over it.
    custom: state.create?.custom, createStep: state.create?.error ? null : state.create?.step ?? null, shorts: state.project?.segments.length ?? 0,
    made: (state.projects ?? []).some((p) => !p.trashed && p.segments.length > 0) });
  if (hint?.then) hint.next = hint.then === 'finish' ? finishTour : () => setTourStage(hint.then);
  if (hint?.back) hint.previous = () => setTourStage(hint.back);
  return hint;
}
function welcomeTour() {
  openDialog(`<div class="stack"><h2>Welcome to Relio Clips</h2>
    <p>Relio turns one long video into short vertical clips (Shorts), with captions, ready for TikTok, Reels and YouTube Shorts.</p>
    <p class="muted small">A short tour shows you each step while you make your first Shorts.</p>
    <div class="row end"><button class="button ghost" id="tour-no">Skip the tour</button><button class="button primary" id="tour-yes">Show me how</button></div></div>`);
  // Esc or a click outside leaves the tour on: its first hint has its own Skip.
  $('#tour-no').addEventListener('click', () => { closeDialog(); track('tour_skipped', { step: 0 }); endTour(); });
  $('#tour-yes').addEventListener('click', () => { closeDialog(); track('tour_started'); tourHint(); });
  $('#tour-yes').focus();
}
/** Skipped: the deletion rule is the one thing nobody may miss, so it is still shown. */
function endTour() {
  setTourStage('done');
  showRetention();
}
function finishTour() {
  track('tour_finished');
  setTourStage('done');
  showRetention('You’ve made your first Shorts! One thing to know');
}

let tourFrame = 0, tourTarget = null;
/** Shows, moves or removes the hint. Runs whenever the page changes (see the observer below). */
function tourHint() {
  // While the tour runs, Home stays calm: the plan offer and the recording question wait for its end (app.css).
  document.documentElement.toggleAttribute('data-touring', ['on', 'edit', 'export'].includes(tourStage()));
  cancelAnimationFrame(tourFrame);
  tourFrame = requestAnimationFrame(() => {
    const hint = currentHint(), target = hint && $(hint.target);
    let bubble = $('#tour-bubble'), ring = $('#tour-ring');
    if (!hint || !target || !target.getBoundingClientRect().width) { bubble?.remove(); ring?.remove(); tourTarget = null; return; }
    if (!bubble) {
      document.body.insertAdjacentHTML('beforeend', '<div id="tour-ring" class="tour-ring" aria-hidden="true"></div><div id="tour-bubble" class="tour-bubble" role="status"></div>');
      bubble = $('#tour-bubble'); ring = $('#tour-ring');
    }
    // A target below the fold is brought into view once, when the hint first points at it.
    if (tourTarget !== target) { tourTarget = target; target.scrollIntoView({ block: 'nearest' }); }
    const html = `<p class="eyebrow">Step ${hint.step} of ${TOUR_STEPS}</p><div class="tour-bar" aria-hidden="true"><div style="width:${Math.round((hint.step / TOUR_STEPS) * 100)}%"></div></div><p>${hint.text}</p>
      <div class="row between"><button class="link" id="tour-skip">Skip tour</button>${hint.button ? `<span class="row tour-buttons">${hint.back ? '<button class="button ghost" id="tour-back">Back</button>' : ''}<button class="button primary" id="tour-next">${hint.button}</button></span>` : ''}</div>`;
    if (bubble.dataset.html !== html) {
      bubble.dataset.html = html;
      bubble.innerHTML = html;
      $('#tour-skip').addEventListener('click', () => { track('tour_skipped', { step: hint.step }); endTour(); });
      $('#tour-back')?.addEventListener('click', hint.previous);
      $('#tour-next')?.addEventListener('click', hint.next);
    }
    const rect = target.getBoundingClientRect();
    Object.assign(ring.style, { left: `${rect.left - 6}px`, top: `${rect.top - 6}px`, width: `${rect.width + 12}px`, height: `${rect.height + 12}px` });
    // Below the target when there is room, otherwise above it; always inside the window. The arrow points at the target's middle.
    const width = bubble.offsetWidth, height = bubble.offsetHeight, gap = 16;
    const below = rect.bottom + gap + height < innerHeight;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), innerWidth - width - 8);
    bubble.dataset.side = below ? 'below' : 'above';
    bubble.style.setProperty('--arrow-x', `${Math.min(Math.max(18, rect.left + rect.width / 2 - left), width - 18)}px`);
    Object.assign(bubble.style, { left: `${left}px`, top: `${below ? rect.bottom + gap : Math.max(8, rect.top - gap - height)}px` });
  });
}
new MutationObserver(tourHint).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
addEventListener('resize', tourHint);
addEventListener('scroll', tourHint, true);

const retentionKey = () => `relio.retention-notice.${userId()}`;
// Saved on the account, so the welcome, tour and deletion notice show once per person, not once per browser or device.
const onboarded = () => state.session?.user?.user_metadata?.onboarded === true;
function markOnboarded() { if (!onboarded()) db()?.auth.updateUser({ data: { onboarded: true } }).catch(() => {}); }
function firstRunNotice() {
  const seen = (key) => { try { return localStorage.getItem(key); } catch { return '1'; } };
  // A tour still running in this browser carries on; anywhere else, an onboarded account sees nothing.
  if (onboarded() && !['on', 'edit', 'export'].includes(tourStage())) return;
  markOnboarded();
  // Accounts that already saw the deletion notice aren't new; they can start the tour from Settings.
  if (!tourStage() && !seen(retentionKey())) { setTourStage('on'); return welcomeTour(); }
  // During the tour the deletion rule waits for its end (finishTour, endTour).
  if (['on', 'edit', 'export'].includes(tourStage())) return;
  if (!seen(retentionKey())) showRetention();
}

function showRetention(title = 'How long your projects are saved') {
  try { localStorage.setItem(retentionKey(), '1'); } catch { /* storage blocked: shown again next time */ }
  openDialog(`<div class="stack"><h2>${title}</h2>
    <p>Inactive projects expire after 1 day on Free, 2 days on Tier 1, 5 days on Creator and 7 days on Studio. Daily cleanup deletes expired projects and their videos from your account and synced devices. Edit, re-analyze or export to restart the timer. Home shows the deadline.</p>
    <p class="muted small">Export the Shorts you want to keep. Exported files on your computer are never touched.</p>
    <div class="row end"><button class="button primary" data-action="close">Got it</button></div></div>`);
}

async function showHome(view = null) {
  const account = userId();
  state.project = null;
  state.create = null;
  state.homeView = view;
  setScreen('home');
  if (userId()) firstRunNotice();
  const [everything, allFolders] = await Promise.all([store.listProjects(), store.listFolders()]);
  if (userId() !== account || state.screen !== 'home') return;
  const all = everything.filter(isMine), folders = allFolders.filter(isMine);
  state.projects = all;
  state.folders = folders;
  // There is no Trash anymore: projects still in it were meant to go, so they are deleted, here and in the cloud.
  const trashed = all.filter((p) => p.trashed);
  if (trashed.length) {
    for (const project of trashed) { await store.deleteProject(project); releaseSources(project); }
    requestSync(0);
  }
  const live = all.filter((p) => !p.trashed);
  const folder = view?.folderId ? folders.find((f) => f.id === view.folderId) : null;
  if (view?.folderId && !folder) return showHome();
  setUrl(folder ? folderPath(folder) : '/app');
  const inFolder = (id) => live.filter((p) => p.folderId === id);

  const card = (p) => {
    const poster = p.media.find((m) => m.thumbnail)?.thumbnail;
    const making = remoteTask(p.id);
    const info = making ? `<span class="making small"><span class="spinner" aria-hidden="true"></span><span>Making Shorts…</span></span>`
      : `<span class="muted small">${plural(p.segments.length, 'Short')} · ${dateText(p.updated ?? p.created)}</span>`;
    const expiry = `<time class="missing small" data-expiry="${esc(p.id)}" translate="no" hidden></time>`;
    const body = `<div class="poster">${poster ? `<img alt="" src="${poster}">` : ''}<span class="badge">${clock(p.media[0]?.duration ?? 0)}</span>${making ? makingOverlay(making) : ''}</div>
          <strong class="p-title">${esc(p.title)}</strong>${info}${expiry}`;
    return `<div class="project-card" draggable="true" data-project="${esc(p.id)}">
          <button class="open" data-action="open" data-id="${esc(p.id)}">${body}</button>
          <button class="card-menu" data-action="project-menu" data-id="${esc(p.id)}" aria-label="Options for ${esc(p.title)}" aria-haspopup="menu">⋯</button></div>`;
  };
  const grid = (list) => (list.length ? `<div class="grid">${list.map(card).join('')}</div>` : '');
  const back = '<button class="link back-home" data-action="home">← Home</button>';

  let html;
  if (folder) {
    const list = inFolder(folder.id);
    html = `${back}<div class="row between"><h2 translate="no">${esc(folder.name)}</h2>
        <button class="card-menu shown" data-action="folder-menu" data-id="${esc(folder.id)}" aria-label="Folder options" aria-haspopup="menu">⋯</button></div>
      ${grid(list) || `<div class="empty"><strong>This folder is empty</strong><span class="muted">Go back to Projects and drag a project onto this folder, or open a project’s ⋯ menu › Move to folder.</span></div>`}`;
  } else {
    const tiles = folders.map((f) => `<div class="folder-tile" data-folder="${esc(f.id)}">
        <button class="open" data-action="open-folder" data-id="${esc(f.id)}">${folderIcon}<span><strong translate="no">${esc(f.name)}</strong><span class="muted small">${plural(inFolder(f.id).length, 'project')}</span></span></button>
        <button class="card-menu" data-action="folder-menu" data-id="${esc(f.id)}" aria-label="Options for ${esc(f.name)}" aria-haspopup="menu">⋯</button></div>`).join('');
    const loose = live.filter((p) => !folders.some((f) => f.id === p.folderId));
    html = `<button class="start-card" data-action="create">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 8v8M8 12h8"/></svg>
        <span class="start-text"><strong>Start creating</strong><span>Choose a video to turn its highlights into Shorts.</span></span>
        <span class="start-arrow" aria-hidden="true">→</span></button>
      <div class="row between"><h2>Projects</h2><button class="link new-folder" data-action="new-folder">${folderIcon}New folder</button></div>
      ${tiles ? `<div class="folders">${tiles}</div>` : ''}
      ${grid(loose) || (live.length === 0 ? '<div class="empty"><strong>No projects yet</strong><span class="muted">Drop a video here or choose Start creating.</span></div>' : '')}`;
  }
  $('#app').innerHTML = `<section class="dashboard"><div class="notice" id="expiry-warning" translate="no" hidden></div>${html}</section>`;
  updateExpiry();
  renderUsage();
}

// MARK: Menus and the small dialogs behind them

function closeMenu() {
  $('#menu')?.remove();
}

/** A pop-up menu next to `anchor` (or at the pointer for a right-click). Items are { label, run, danger } or '-' for a divider. */
function openMenu(items, anchor, point = null) {
  closeMenu();
  const menu = document.createElement('div');
  menu.id = 'menu';
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    if (item === '-') { menu.append(document.createElement('hr')); continue; }
    const button = Object.assign(document.createElement('button'), { textContent: item.label, className: item.danger ? 'danger' : '' });
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', () => { closeMenu(); item.run(); });
    menu.append(button);
  }
  document.body.append(menu);
  const box = menu.getBoundingClientRect();
  const rect = anchor?.getBoundingClientRect();
  const x = point ? point.x : rect.right - box.width, y = point ? point.y : rect.bottom + 4;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - box.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - box.height - 8))}px`;
  menu.querySelector('button')?.focus();
}

/** Changes a project in storage without counting as an edit of its content. */
async function changeProject(id, change) {
  const project = await store.loadProject(id);
  if (!project) return;
  change(project);
  await store.saveProject(project, { touch: false });
  showHome(state.homeView);
}

/** Deletes a project for good in one step: here, in the cloud copy of the account, and its stored video (unless another project
 * uses the same video). Opening the ⋯ menu first is what guards against a slip. */
/** Asks for a code sent to the account's email, then deletes the account. The database also refuses without a fresh code. */
async function deleteAccount() {
  const user = state.session?.user;
  if (!user?.email) return;
  const say = (text) => { if ($('#delete-account-note')) $('#delete-account-note').textContent = text; };
  say('Sending a code to your email…');
  const { error } = await db().auth.signInWithOtp({ email: user.email, options: { shouldCreateUser: false } });
  if (error) return say(`Couldn't send the code: ${error.message}`);
  say('');
  openDialog(`<form id="delete-form" class="stack"><h2>Delete your account?</h2>
    <p>Your projects, Shorts, stats and every video in the cloud are deleted for good. This can't be undone.</p>
    <p>We sent a code to <strong>${esc(user.email)}</strong>. Enter it to confirm.</p>
    <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="Code from the email" aria-label="Code from the email">
    <p id="delete-form-note" class="error small" role="alert"></p>
    <div class="row end"><button type="button" class="button ghost" data-action="close">Cancel</button><button class="button ghost danger">Delete for good</button></div></form>`);
  const form = $('#delete-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = form.elements.code.value.replace(/\D/g, '');
    const note = $('#delete-form-note');
    if (token.length < 6) { note.textContent = 'Enter the code from the email.'; return; }
    form.querySelector('button.danger').disabled = true;
    note.textContent = 'Checking…';
    const { error: wrong } = await db().auth.verifyOtp({ email: user.email, token, type: 'email' });
    if (wrong) { form.querySelector('button.danger').disabled = false; note.textContent = 'That code is wrong or has expired. Check the newest email, or cancel and try again.'; return; }
    closeDialog();
    await removeAccount(user);
  });
}

/** Deletes the account for good: the plan's monthly charge first, then every cloud video, then the account with all its rows, then this browser's copy. */
async function removeAccount(user) {
  const note = (text) => { if (userId() === user.id && $('#delete-account-note')) $('#delete-account-note').textContent = text; };
  const token = accountToken(user.id);
  note('Deleting…');
  // A deleted account can't be found again, so WayForPay must stop charging the card before it goes (api/pay.js).
  const response = await fetch('/api/pay?action=cancel', { method: 'POST', headers: { Authorization: `Bearer ${await token()}` } }).catch(() => null);
  if (!response || (!response.ok && response.status !== 404)) {
    const body = await response?.json().catch(() => ({}));
    return note(`Your account wasn't deleted: your plan couldn't be cancelled. ${body?.error ?? 'Check your connection and try again.'}`);
  }
  try {
    await removeAllVideos({ token });
  } catch (error) {
    // Stop here, so no video is left behind in the cloud without an account; with no cloud storage set up there is nothing to remove.
    if (error.kind !== 'unavailable') return note(`Your account wasn't deleted: ${error.message}`);
  }
  let result;
  try {
    const jwt = await token();
    // Pin the confirmed account even if Supabase refreshes its shared session before sending.
    result = await db().rpc('delete_my_account').setHeader('Authorization', `Bearer ${jwt}`);
  } catch (error) { return note(`Your account wasn't deleted: ${error.message}`); }
  const { error } = result;
  if (error) return note(`Your account wasn't deleted: ${error.message}`);
  await store.deleteOwner(user.id);
  if (userId() === user.id) {
    await db().auth.signOut().catch(() => {});
    if (userId() === user.id) setSession(null);
    renderGate();
  }
}

/** Emails a link to choose a new password; the link opens the reset form on the sign-in page. */
async function changePassword() {
  const email = state.session?.user?.email;
  const note = $('#password-note');
  if (!email || !note) return;
  note.textContent = 'Sending…';
  const { error } = await db().auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/login?mode=reset' });
  note.textContent = error ? `Couldn't send the email: ${error.message}` : `We sent a link to ${email}. Open it to choose a new password.`;
}

function releaseSources(project) {
  for (const { id } of project.media) {
    state.sources.get(id)?.input.dispose();
    state.sources.delete(id);
  }
}

async function deleteProjectNow(id) {
  const project = await store.loadProject(id);
  if (!project || !confirm(`Are you sure you want to delete “${project.title}”? It is deleted for good, including its video in the cloud.`)) return;
  await store.deleteProject(project);
  releaseSources(project);
  requestSync(0);
  showHome(state.homeView);
}

function projectMenu(id, anchor, point) {
  const project = state.projects.find((p) => p.id === id);
  if (!project) return;
  openMenu([
    { label: 'Rename', run: () => askName('Rename project', project.title, 'Rename', (name) => changeProject(id, (p) => { p.title = name; })) },
    { label: 'Move to folder…', run: () => moveDialog(project) },
    ...(project.folderId ? [{ label: 'Remove from folder', run: () => changeProject(id, (p) => { delete p.folderId; }) }] : []),
    { label: 'Show stats', run: () => statsDialog(project) },
    '-',
    { label: 'Delete', danger: true, run: () => deleteProjectNow(id) },
  ], anchor, point);
}

function folderMenu(id, anchor, point) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  openMenu([
    { label: 'Rename folder', run: () => askName('Rename folder', folder.name, 'Rename', async (name) => { await store.saveFolder({ ...folder, name }); showHome(state.homeView); }) },
    { label: 'Delete folder', danger: true, run: () => deleteFolder(folder) },
  ], anchor, point);
}

/** A one-field dialog: used to name or rename projects and folders. */
function askName(title, value, action, done) {
  openDialog(`<form id="name-form" class="stack"><h2>${esc(title)}</h2>
    <input name="name" value="${esc(value)}" maxlength="100" aria-label="Name" autocomplete="off">
    <div class="row end"><button type="button" class="button ghost" data-action="close">Cancel</button><button class="button primary">${esc(action)}</button></div></form>`);
  const input = $('#name-form input');
  input.select();
  $('#name-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    closeDialog();
    done(name);
  });
}

function newFolder(then = null) {
  askName('New folder', '', 'Create', async (name) => {
    const folder = { id: uuid(), owner: userId(), name, created: new Date().toISOString() };
    await store.saveFolder(folder);
    if (then) await then(folder);
    else showHome(state.homeView);
  });
}

function moveDialog(project) {
  const rows = state.folders.map((f) => `<button class="choice-row ${f.id === project.folderId ? 'on' : ''}" data-move="${esc(f.id)}">${folderIcon}<span translate="no">${esc(f.name)}</span>${f.id === project.folderId ? '<span class="muted small">current</span>' : ''}</button>`).join('');
  openDialog(`<div class="stack"><h2>Move to folder</h2><p class="muted small" translate="no">${esc(project.title)}</p>
    <div class="stack">${rows || '<p class="muted small">No folders yet.</p>'}</div>
    <button class="button ghost" data-move="new">New folder…</button>
    <div class="row end"><button class="button ghost" data-action="close">Cancel</button></div></div>`);
  $('#dialog').querySelectorAll('[data-move]').forEach((button) => button.addEventListener('click', () => {
    closeDialog();
    if (button.dataset.move === 'new') newFolder((folder) => changeProject(project.id, (p) => { p.folderId = folder.id; }));
    else changeProject(project.id, (p) => { p.folderId = button.dataset.move; });
  }));
}

async function deleteFolder(folder) {
  if (!confirm(`Delete the folder “${folder.name}”? Its projects go back to Projects.`)) return;
  for (const project of state.projects.filter((p) => p.folderId === folder.id)) {
    delete project.folderId;
    await store.saveProject(project, { touch: false });
  }
  await store.deleteFolder(folder.id);
  showHome();
}

function statsDialog(project) {
  const total = (list, key) => list.reduce((sum, item) => sum + (item[key] ?? 0), 0);
  const sizes = [...new Set(project.media.map((m) => `${m.width} × ${m.height}`))];
  const rows = [
    ['Shorts', project.segments.length],
    ['Total length of Shorts', clock(total(project.segments, 'duration'))],
    ['Exported videos', project.exported ?? 0],
    ['Source videos', project.media.length],
    ['Source length', clock(total(project.media, 'duration'))],
    ['Resolution', sizes.join(', ') || '—'],
    ['Created', dateText(project.created)],
    ['Size on disk', bytes(total(project.media, 'size'))],
  ];
  openDialog(`<div class="stack"><h2 translate="no">${esc(project.title)}</h2><dl class="stats">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="row end"><button class="button primary" data-action="close">OK</button></div></div>`);
}

// Right-click on a card or folder opens the same menu as its ⋯ button.
document.addEventListener('contextmenu', (event) => {
  const project = event.target.closest('[data-project]'), folder = event.target.closest('[data-folder]');
  if (!project && !folder) return;
  event.preventDefault();
  const point = { x: event.clientX, y: event.clientY };
  if (project) projectMenu(project.dataset.project, null, point);
  else folderMenu(folder.dataset.folder, null, point);
});
document.addEventListener('mousedown', (event) => { if (!event.target.closest('#menu')) closeMenu(); });

// Dragging a project onto a folder moves it there.
let dragged = null;
document.addEventListener('dragstart', (event) => {
  const card = event.target.closest?.('[data-project]');
  if (!card) return;
  dragged = card.dataset.project;
  event.dataTransfer.setData('text/plain', dragged);
  event.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragend', () => { dragged = null; for (const tile of document.querySelectorAll('.folder-tile.over')) tile.classList.remove('over'); });
document.addEventListener('dragover', (event) => {
  const tile = event.target.closest?.('[data-folder]');
  if (dragged && tile) { event.preventDefault(); tile.classList.add('over'); }
});
document.addEventListener('dragleave', (event) => event.target.closest?.('[data-folder]')?.classList.remove('over'));
document.addEventListener('drop', (event) => {
  const tile = event.target.closest?.('[data-folder]');
  if (!dragged || !tile) return;
  event.preventDefault();
  const id = dragged;
  dragged = null;
  changeProject(id, (p) => { p.folderId = tile.dataset.folder; });
});

// Dropping a video anywhere on Home or on the first Create step starts Shorts from it.
let dragDepth = 0;
const dropAllowed = () => state.session && (state.screen === 'home' || (state.screen === 'create' && state.create?.step === 1));
const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
document.addEventListener('dragenter', (event) => {
  if (!hasFiles(event) || !dropAllowed()) return;
  event.preventDefault();
  dragDepth++;
  $('#drop-overlay').hidden = false;
});
document.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) $('#drop-overlay').hidden = true;
});
document.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').hidden = true;
  const file = [...event.dataTransfer.files].find((f) => f.type.startsWith('video/') || !f.type);
  if (file && dropAllowed()) startCreate({ file });
});

// MARK: Create Shorts (four setup steps, followed by analysis)

// Names as Relio AI is told them; Auto detects the language once per video.
const LANGUAGES = ['auto', 'English', 'Ukrainian', 'Polish', 'German', 'French', 'Spanish', 'Italian', 'Portuguese', 'Dutch', 'Czech',
  'Lithuanian', 'Latvian', 'Estonian', 'Romanian', 'Turkish', 'Russian', 'Arabic', 'Hindi', 'Japanese', 'Korean', 'Chinese'];
const LENGTHS = [[0, 'Auto'], [15, '15 seconds'], [30, '30 seconds'], [45, '45 seconds'], [60, '60 seconds'], [90, '90 seconds']];
// Round down rather than up: the initial custom end must never exceed the source duration.
const defaultCustomEnd = (seconds) => { const end = Math.floor(seconds / 60 * 1000) / 1000; return end > 0 ? (end * 60 <= seconds ? end : end - 0.001) : seconds / 60 * (1 - Number.EPSILON); };

function startCreate({ project = null, media = null, file = null } = {}) {
  setScreen('create');
  state.create = {
    step: media ? 2 : 1, project, media, ...autoSettings(), custom: false,
    customEnd: media ? defaultCustomEnd(media.duration) : 0, busy: false, error: '',
  };
  if (file) chooseVideo(file);
  else { renderCreate(); if (media) checkQuote(state.create); }
}

async function chooseVideo(file) {
  const c = state.create;
  if (!c || c.busy || state.task) return;
  track('video_selected');
  const account = userId();
  const isCurrent = () => state.create === c && userId() === account;
  c.error = '';
  c.busy = true;
  renderCreate();
  try {
    // A video chosen before and never used for Shorts leaves nothing behind.
    if (c.project && c.project.segments.length === 0) {
      await store.deleteProject(c.project);
      releaseSources(c.project);
      if (!isCurrent()) return;
    }
    const project = { id: uuid(), owner: userId(), title: file.name.replace(/\.[^.]+$/, ''), created: new Date().toISOString(), media: [], segments: [], transcripts: {} };
    const media = await importMedia(project, file, isCurrent);
    if (!isCurrent()) return;
    await store.saveProject(project);
    if (!isCurrent()) return;
    Object.assign(c, { ...autoSettings(), project, media, customEnd: defaultCustomEnd(media.duration), step: 2, custom: false, quote: null });
  } catch (error) {
    c.error = error.message || 'That file is not a video this browser can read.';
  }
  c.busy = false;
  if (isCurrent()) { renderCreate(); if (c.media && !c.error) checkQuote(c); }
}

/** Why the custom range can't be used, or null when it can. */
function rangeProblem(c) {
  if (c.region !== 'custom') return null;
  const total = c.media.duration / 60;
  return Number.isFinite(c.customStart) && Number.isFinite(c.customEnd) && c.customStart >= 0 && c.customEnd > c.customStart && c.customEnd <= total ? null : `Choose a range inside the video: from 0 to ${defaultCustomEnd(c.media.duration)} minutes, with the end after the start.`;
}

function renderQuote(c) {
  const host = $('#analysis-quote');
  if (!host || c !== state.create) return;
  const q = c.quote;
  const uk = LOCALE === 'uk';
  const display = (n) => minuteLabel(n, uk);
  const blocked = !q || q.cost > q.left;
  for (const button of document.querySelectorAll('[data-create="make"], [data-create="auto"]')) {
    button.disabled = blocked || Boolean(rangeProblem(c));
  }
  if (!q) {
    host.innerHTML = c.quoteError
      ? '<span class="notice">Couldn’t check your minutes.</span> <button class="link" data-create="quote">Try again</button>'
      : '<span class="muted">Checking your minutes…</span>';
    return;
  }
  const cost = uk ? `Буде використано ${display(q.cost)} · залишилося ${display(q.left)}` : `Uses ${display(q.cost)} · ${display(q.left)} remaining`;
  const detail = q.runs ? 'Re-analysis uses half the original charge, rounded up.'
    : !q.cost ? 'This video was already counted. You can resume at no extra cost.'
    : q.capped ? 'On Free, one video uses at most 20 minutes, even for a shorter range.'
    : 'Your full video counts, even when you select a shorter range.';
  host.innerHTML = `<strong translate="no">${cost}</strong><span class="muted small">${detail}</span>
    ${blocked ? '<span class="notice">Not enough minutes</span> <a class="link" href="/app/settings/plan">See plans or buy minutes</a> <button class="link" data-create="quote">Check again</button>' : ''}`;
}

async function checkQuote(c) {
  const media = c.media, account = userId(), attempt = Symbol();
  c.quoteAttempt = attempt;
  c.quote = null;
  c.quoteError = false;
  renderQuote(c);
  const current = () => state.create === c && c.media === media && c.quoteAttempt === attempt && userId() === account;
  try {
    const key = await serverKey(media);
    if (!current()) return;
    const quote = await quoteAnalysis(db(), account, key, media.duration);
    if (!current()) return;
    c.quote = quote;
    if (quote.cost > quote.left && c.blockedKey !== key) track('limit_reached');
    c.blockedKey = quote.cost > quote.left ? key : null;
  } catch {
    if (!current()) return;
    c.quoteError = true;
  }
  renderQuote(c);
}

// Keep the active number field in place while typing, including incomplete decimals.
function updateRange(c) {
  const problem = rangeProblem(c);
  const range = problem ? null : clipRange(c);
  const field = $('#short-count'), message = $('#range-summary');
  if (range) c.count = range.count;
  if (field) {
    field.disabled = !range;
    if (range && field.options.length !== range.max + 1) {
      field.replaceChildren(new Option('Auto', '0'));
      for (let n = 1; n <= range.max; n++) field.add(new Option(plural(n, 'Short'), String(n)));
    }
    field.value = String(c.count);
  }
  if (message) {
    message.classList.toggle('error', Boolean(problem));
    message.textContent = problem || (LOCALE === 'uk'
      ? `${clock(range.start)} – ${clock(range.end)} · до ${range.target} Shorts`
      : `${clock(range.start)} – ${clock(range.end)} · up to ${plural(range.target, 'Short')}`);
  }
  const next = $('[data-create="next"]');
  if (next) next.disabled = Boolean(problem);
  renderQuote(c);
}

function renderCreate() {
  const c = state.create;
  setUrl(`/app/create/${CREATE_STEPS[c.step - 1]}`);
  const eyebrow = (n, label) => `<p class="eyebrow">Step ${n} of ${CREATE_STEPS.length} · ${label}</p>`;
  const back = `<button class="link back" data-action="home">← Back to Home</button>`;
  // Every step ends in the same bar, pinned to the bottom of the window: Back on the left, the next step on the right, never scrolled away.
  const actions = (left, right) => `<div class="create-actions">${left}<span class="create-dots" aria-hidden="true">${CREATE_STEPS.map((_, i) => `<i class="${i < c.step ? 'on' : ''}"></i>`).join('')}</span>${right}</div>`;
  const prev = '<button class="button ghost" data-create="prev">← Back</button>';
  const summary = `<div class="analysis-summary">
      ${c.media?.thumbnail ? `<img alt="" src="${esc(c.media.thumbnail)}">` : ''}
      <div class="analysis-file"><strong translate="no">${esc(c.media?.name)}</strong>
        <span class="small muted" id="range-summary" aria-live="polite"></span></div>
      <div class="analysis-quote" id="analysis-quote" role="status"></div>
    </div>${c.media && store.isTemporary(c.media.id)
      ? '<p class="notice small">Keep this tab open. Your browser will discard its local copy of this video when the tab closes.</p>' : ''}`;
  let html;
  if (c.step === 1) {
    html = `<h2 class="big">Choose a video</h2><p class="muted small">At least ${MIN_VIDEO_SECONDS / 60} minutes long.</p>
      <label class="drop-card ${c.busy ? 'busy' : ''}"><input id="pick" class="file-input" type="file" accept="video/*" aria-label="Choose a video" ${c.busy ? 'disabled' : ''}>
        <span class="drop-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 16V4m-5 5 5-5 5 5M5 20h14"/></svg></span>
        <strong>${c.busy ? 'Reading the video…' : 'Drop a video here'}</strong>
        ${c.busy ? '' : '<span class="muted small">or</span><span class="button primary">Choose a video</span>'}</label>
      <p class="muted small">Relio saves your project and uploads the video to your account if it fits.</p>
      ${c.error ? `<p class="error" role="alert">${esc(c.error)}</p>` : ''}${back}`;
  } else if (c.step === 2 && !c.custom) {
    html = `<p class="eyebrow">Video ready</p><h2 class="big">Make your Shorts</h2>
      <p class="muted">Auto finds highlights, chooses clip lengths and styles the captions.</p>
      ${summary}
      <button class="button primary auto-create" data-create="auto" disabled>Make Shorts with Auto</button>
      <button class="link" data-create="custom">Customize settings</button>
      <button class="link back" data-create="different">← Choose a different video</button>`;
  } else if (c.step === 2) {
    html = `${eyebrow(2, 'Set up Shorts')}<h2 class="big">Choose your Short settings</h2>
      ${summary}
      <div class="panel">
        <div class="settings-row">
          <label>How many <select id="short-count"></select></label>
          <label>Approx. length <select id="length">${LENGTHS.map(([v, t]) => `<option value="${v}" ${v === c.duration ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
          <label>Language <select id="language">${LANGUAGES.map((l) => `<option value="${l}" ${l === c.language ? 'selected' : ''}>${l === 'auto' ? 'Auto' : l}</option>`).join('')}</select></label>
          <label>Take clips from <select id="region">${Object.entries(REGION_TITLES).map(([k, t]) => `<option value="${k}" ${k === c.region ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        </div>
        ${c.region === 'custom' ? `<div class="settings-row"><label>Start (minutes) <input id="from" type="number" min="0" step="any" value="${Number.isFinite(c.customStart) ? c.customStart : ''}"></label>
          <label>End (minutes) <input id="to" type="number" min="0" step="any" value="${Number.isFinite(c.customEnd) ? c.customEnd : ''}"></label></div>
          ` : ''}
        <label>What should Relio look for? <span class="muted small">Optional</span>
          <input type="text" id="clip-focus" maxlength="160" placeholder="Funny reactions, pricing advice, a comeback…" value="${esc(c.focus ?? '')}" aria-describedby="focus-help"></label>
        <p id="focus-help" class="muted small">Relio AI prioritizes moments that match your topic. Leave blank for the strongest highlights overall.</p>
      </div>
      ${actions('<button class="button ghost" data-create="defaults">← Back to Auto</button>', '<button class="button primary" data-create="next">Next: Captions →</button>')}`;
  } else if (c.step === 3) {
    html = `${eyebrow(3, 'Choose captions')}<h2 class="big">Choose your captions</h2><p class="muted">You can change this for each Short later.</p>
      <div class="cards">${CAPTION_STYLES.map((s) => `<button class="choice ${s === c.style ? 'on' : ''}" data-style="${s}" aria-pressed="${s === c.style}"><canvas class="style-preview" data-preview="${s}" aria-hidden="true"></canvas><strong>${STYLE_TITLES[s]}</strong><span class="muted small">${STYLE_DETAILS[s]}</span></button>`).join('')}
        <button class="choice ${c.style === 'none' ? 'on' : ''}" data-style="none" aria-pressed="${c.style === 'none'}"><span class="style-preview no-captions" aria-hidden="true">Aa</span><strong>No captions</strong><span class="muted small">Shorts start without captions. Turn them on for any Short later.</span></button></div>
      ${actions(prev, '<button class="button primary" data-create="next">Next: Kind of video →</button>')}`;
  } else {
    html = `${eyebrow(4, 'Choose content type')}<h2 class="big">What kind of video is it?</h2><p class="muted">This tunes how Relio picks moments and frames them.</p>
      <div class="cards">${VIDEO_TYPES.map((t) => `<button class="choice ${t === c.videoType ? 'on' : ''}" data-type="${t}" aria-pressed="${t === c.videoType}"><strong>${VIDEO_TYPE_TITLES[t]}</strong><span class="muted small">${VIDEO_TYPE_DETAILS[t]}</span></button>`).join('')}</div>
      ${summary}
      ${actions(prev, '<button class="button primary" data-create="make" disabled>Make Shorts</button>')}`;
  }
  $('#app').innerHTML = `<section class="create">${html}</section>`;
  if (c.media && c.step > 1) updateRange(c);
  for (const canvas of document.querySelectorAll('[data-preview]')) stylePreview(canvas, canvas.dataset.preview);
  $('#pick')?.addEventListener('change', (event) => event.target.files[0] && chooseVideo(event.target.files[0]));
  $('#short-count')?.addEventListener('change', (event) => { c.count = Number(event.target.value); updateRange(c); });
  $('#length')?.addEventListener('change', (event) => { c.duration = Number(event.target.value); });
  $('#region')?.addEventListener('change', (event) => { c.region = event.target.value; renderCreate(); $('#region')?.focus(); });
  $('#clip-focus')?.addEventListener('input', (event) => { c.focus = event.target.value; });
  $('#language')?.addEventListener('change', (event) => { c.language = event.target.value; });
  for (const [id, key] of [['#from', 'customStart'], ['#to', 'customEnd']]) {
    $(id)?.addEventListener('input', (event) => { c[key] = event.target.valueAsNumber; updateRange(c); });
  }
}

async function createAction(action) {
  const c = state.create;
  if (!c || c.busy || state.task) return;
  if (action === 'quote') return checkQuote(c);
  if (action === 'custom') c.custom = true;
  else if (action === 'defaults') Object.assign(c, autoSettings(), { custom: false, customEnd: defaultCustomEnd(c.media.duration) });
  else if (action === 'prev') c.step -= 1;
  else if (action === 'next') { if (rangeProblem(c)) return; c.step += 1; }
  else if (action === 'different') {
    // An import that never made Shorts leaves nothing behind.
    if (c.project && c.project.segments.length === 0) {
      await store.deleteProject(c.project);
      releaseSources(c.project);
      if (state.create !== c) return;
    }
    Object.assign(c, { step: 1, project: null, media: null, error: '' });
  } else if (action === 'make' || action === 'auto') {
    if (!c.quote || c.quote.cost > c.quote.left || rangeProblem(c)) return;
    state.project = c.project;
    return makeShorts(c.media, {
      count: c.count, duration: c.duration, region: c.region, videoType: c.videoType, captionStyle: c.style, language: c.language, focus: c.focus,
      customStart: c.customStart * 60, customEnd: c.customEnd * 60,
    }, c.quote);
  }
  renderCreate();
}

// MARK: Settings (Account, Overview, Usage): the website's dashboard, now inside the app. No plans or prices for now.

const SETTINGS_TABS = ['account', 'overview', 'usage', ...(PLANS_ON ? ['plan'] : [])];
const count = new Intl.NumberFormat();
const lengthText = (seconds) => { const s = Math.round(seconds); return s >= 60 ? `${count.format(Math.floor(s / 60))}m ${s % 60}s` : `${s}s`; };

/** Totals over the whole export history, and the latest 50 rows for the table. Row level security returns only this account's. */
async function loadExports() {
  const totals = { exports: 0, shorts: 0, seconds: 0, latest: [] };
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await db().from('exports').select('id, created_at, short_count, seconds, quality')
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, from + 999);
    if (error) throw error;
    for (const row of data) {
      totals.exports += 1; totals.shorts += row.short_count; totals.seconds += row.seconds;
      if (totals.latest.length < 50) totals.latest.push(row);
    }
    if (data.length < 1000) break;
  }
  return totals;
}

const syncText = (s) => ({
  idle: 'Waiting to sync…', syncing: 'Syncing…', unavailable: s.message, error: `Sync failed: ${s.message}`,
  ok: `Up to date${s.last ? ` · ${s.last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`,
}[s.state]);
onSyncStatus((s) => { const el = $('#sync-text'); if (el) el.textContent = syncText(s); });

/** Live clipping: recordings keep running in the background; a moment opens in Create Shorts like a chosen file. */
// Live's home lists the recordings (/app/live); opening one, or starting a new one, shows the recording screen
// (/app/live/<channel>, /app/live/kick/<channel>, /app/live/new).
function showLive(channel) {
  if (!state.session) return renderGate();
  setScreen('live');
  state.liveView = channel;
  if (channel === undefined) {
    setUrl('/app/live');
    return mountLiveHome($('#app'), db, (key) => showLive(key));
  }
  setUrl(`/app/live/${channel ?? 'new'}`);
  mountLive($('#app'), db, channel, { home: () => showLive(), open: (key) => showLive(key) });
}

/** Make a video: many photos and videos in, one vertical video out (makeavideo.js). */
function showMakeVideo() {
  if (!state.session) return renderGate();
  setScreen('makeavideo');
  setUrl('/app/makeavideo');
  mountMakeVideo($('#app'), { accessToken: accountToken(), day: localDay(), watermark: !paidPlan() });
}

async function showSettings(tab = state.settingsTab ?? 'account') {
  const account = userId();
  // Old addresses: the export history moved into Overview, and plans are switched off for now.
  if (tab === 'exports' || (tab === 'plans' && !PLANS_ON)) tab = 'overview';
  if (tab === 'plans') tab = 'plan';
  if (!SETTINGS_TABS.includes(tab)) tab = 'account';
  state.settingsTab = tab;
  setScreen('settings');
  setUrl(`/app/settings/${tab}`);
  if (state.session && (tab === 'usage' || tab === 'plan' || tab === 'account')) await refreshUsage();
  if (userId() !== account || state.screen !== 'settings' || state.settingsTab !== tab) return;
  const u = state.usage;
  const email = state.session?.user?.email;
  const used = u ? `${Math.ceil(u.used)} of ${Math.floor(u.allowance)} min used` : 'Minutes used';
  const NAV = [
    ['account', 'Account', email ?? 'Sign in to track your stats', '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0"/>', 'Your profile, sign-in and sync.'],
    ['overview', 'Export history', 'Stats and exports', '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>', 'Every Short you have exported.'],
    ['usage', 'Usage', used, '<path d="M5 18a8 8 0 1 1 14 0M12 18l4-6"/>', 'Minutes of video you can make Shorts from, and your space for videos in the cloud.'],
    ...(PLANS_ON ? [['plan', 'Plan', state.plan?.name ?? 'Plans and extra packs', '<path d="M3 7h18v12H3zM3 11h18M7 15h4"/>', 'Your plan, what it includes, and extra minutes or Live hours.']] : []),
  ];
  const [, title] = NAV.find(([id]) => id === tab);
  let body;
  if (tab === 'usage') {
    const percent = u ? Math.min(100, u.used / u.allowance * 100) : 0;
    const plan = state.plan, paid = plan && plan.tier !== 'free';
    body = `<div class="box">
        <div class="big-number"><b>${u ? Math.ceil(u.used) : '—'}</b><span>${u ? `of ${Math.floor(u.allowance)} minutes used` : state.session ? 'Usage is unavailable. Check your connection and try again.' : 'Sign in to see usage.'}</span></div>
        <div class="meter ${percent >= 85 ? 'warn' : ''}"><div style="width:${percent}%"></div></div>
        ${u ? `<p class="muted small">${Math.max(0, Math.floor(u.allowance - u.used))} minutes left.</p>` : ''}
        <p class="muted small">${paid ? `Your plan includes ${plan.upload_minutes} minutes of video each month; the count starts again on the 1st.` : `The Free plan includes ${plan?.upload_minutes ?? 20} minutes of video each month; the count starts again on the 1st.`} Re-analysis uses half the original charge, rounded up.</p>
      </div>
      ${email ? `<div class="box"><strong>Videos in the cloud</strong><p id="cloud-video-text">Checking…</p><div class="meter"><div id="cloud-video-bar"></div></div>
        <p class="muted small">Videos you add are saved to your account too, so a project opens on any device without choosing the file again. The same video is stored once, however many projects use it. When a new video doesn’t fit, Relio asks before deleting your oldest cloud videos. A video bigger than all your space stays on its device.</p>
        <button class="button ghost" id="retry-upload" data-action="retry-upload" hidden>Try uploading again</button></div>` : ''}
      <form id="promo-form" class="box">
        <label for="promo-code"><strong>Promo code</strong><span class="muted small">Need more minutes? Ask for a promo code, then enter it here.</span></label>
        <div class="row"><input id="promo-code" name="code" placeholder="Enter code" autocomplete="off"><button class="button primary">Redeem</button></div>
        <p id="promo-status" class="muted small" role="status"></p>
      </form>`;
  } else if (tab === 'plan') {
    const plan = state.plan, paid = plan && plan.tier !== 'free', live = state.live;
    const when = (d) => new Date(d).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
    const renew = plan?.sub?.scheduled_change?.action === 'cancel' ? `Ends on ${when(plan.sub.scheduled_change.effective_at)}`
      : plan?.sub?.status === 'past_due' ? 'The last payment failed: check your card, or the plan ends in a few days'
      : plan?.sub?.next_billed_at ? `Renews on ${when(plan.sub.next_billed_at)}${planPrice(plan) ? ` · ${planPrice(plan)} a month` : ''}` : paid ? '' : 'No payment needed';
    const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
    const unlimited = u && u.allowance >= 99_999;
    // Unlimited accounts see the same card as everyone, with their real allowance.
    const uv = u;
    const icon = (path) => `<span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24">${path}</svg></span>`;
    body = plan ? `<div class="dash-plan plan-hero"><div class="dash-main">
          <span class="dash-eyebrow">Your plan</span>
          <b class="dash-big">${esc(plan.name)}</b>
          <span class="dash-sub">${esc(renew)}</span>
          <div class="dash-actions">${!plan.sub ? '' : plan.sub.scheduled_change?.action !== 'cancel' ? '<button class="button dash-buy" data-action="manage-plan">Cancel plan</button>'
            : (() => { const t = (window.PRISM_TIERS ?? []).find((x) => x.name === plan.name); return t ? `<a class="button primary dash-buy" href="/pricing?plan=${encodeURIComponent(t.id)}" data-plan="${esc(t.id)}">Resubscribe</a>` : ''; })()}</div>
          <p id="manage-note" class="small plan-note" role="alert" hidden></p>
        </div>
        ${plan.features.length ? `<ul class="dash-includes" aria-label="Included in your plan">${plan.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="plan-meters">
        <div class="box meter-card">${icon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3Z"/>')}<span class="muted small">Video minutes this month${unlimited ? ' · Unlimited account' : ''}</span>
          <div class="big-number"><b>${uv ? Math.ceil(uv.used) : '—'}</b><span>${uv ? `of ${Math.floor(uv.allowance)} min used` : 'Unavailable'}</span></div>
          <div class="meter ${uv && uv.used / uv.allowance >= 0.85 ? 'warn' : ''}"><div style="width:${uv ? Math.min(100, uv.used / uv.allowance * 100) : 0}%"></div></div></div>
        <div class="box meter-card">${icon('<circle cx="12" cy="12" r="3"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/>')}<span class="muted small">Live hours this month</span>
          <div class="big-number"><b>${live ? live.hours_used.toFixed(1) : '—'}</b><span>${live ? `of ${Math.round(live.hours_allowed)} h used` : 'Shown soon'}</span></div>
          <div class="meter ${live && live.hours_used / live.hours_allowed >= 0.85 ? 'warn' : ''}"><div style="width:${live ? Math.min(100, live.hours_used / Math.max(live.hours_allowed, 0.01) * 100) : 0}%"></div></div></div>
      </div>
      ${planCards(plan)}
      <h3 class="group-label">Need more this month?</h3>
      <div class="plan-packs">
        <div class="box pack-card">${icon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3Z"/>')}<span class="pack-text"><strong>100 video minutes</strong><span class="muted small">Added to this month, on top of your plan.</span></span>
          <a class="button primary" href="/pricing?pack=minutes" data-pack="minutes">Buy · €5</a></div>
        <div class="box pack-card">${icon('<circle cx="12" cy="12" r="3"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4"/>')}<span class="pack-text"><strong>10 Live hours</strong><span class="muted small">For recording live streams this month.</span></span>
          <a class="button primary" href="/pricing?pack=live" data-pack="live">Buy · €3</a></div>
      </div>
      <h3 class="group-label">Purchases</h3>
      <div class="box purchases" id="purchases"><p class="muted small">Loading…</p></div>` : `<div class="box plan-box">
        <div class="row between"><span><span class="muted small">Your plan</span><strong class="plan-name">${state.session ? 'Couldn\'t load your plan' : 'Sign in to see your plan'}</strong>
          ${state.session ? '<span class="muted small">Check your connection and open this page again.</span>' : ''}</span>
          <a class="button primary" href="/pricing">See plans</a></div>
      </div>`;
  } else if (tab === 'overview') {
    body = `<div class="dash-stat-row history-stats">
        <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></span><b id="stat-exports">—</b><span>Exports</span></div>
        <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 9l3 2-3 2Z"/></svg></span><b id="stat-shorts">—</b><span>Shorts made</span></div>
        <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg></span><b id="stat-minutes">—</b><span>Minutes of Shorts</span></div>
      </div>
      <div class="box flush history-table"><div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Shorts</th><th scope="col">Length</th><th scope="col">Quality</th></tr></thead><tbody id="export-rows"></tbody></table></div></div>
      <div class="box history-empty" hidden><strong>No exports yet</strong></div>
      <p id="stats-note" class="muted small" role="status">Loading your export history…</p>`;
  } else {
    const initial = esc((email ?? '?')[0].toUpperCase());
    const plan = state.plan, paid = plan && plan.tier !== 'free';
    const unlimited = u && u.allowance >= 99_999;
    // Unlimited accounts see the same card as everyone, with their real allowance.
    const uv = u;
    const left = uv ? Math.max(0, Math.floor(uv.allowance - uv.used)) : null;
    const dash = !email ? '' : `<div class="dash-grid">
        <div class="dash-plan"><div class="dash-main">
          <span class="dash-eyebrow">${esc(plan?.name ?? 'Free')} plan${unlimited ? ' · Unlimited' : ''}</span>
          <b class="dash-big">${left ?? '—'}<small> min left</small></b>
          <div class="dash-meter"><div style="width:${uv ? Math.min(100, uv.used / uv.allowance * 100) : 0}%"></div></div>
          <span class="dash-sub">${uv ? `${Math.ceil(uv.used)} of ${Math.floor(uv.allowance)} minutes used this month` : 'Usage is unavailable right now.'}</span>
          <div class="dash-actions">${PLANS_ON ? `<button class="button dash-cta" data-action="settings-tab" data-tab="plan">${paid ? 'Manage plan' : 'Upgrade'}</button>${unlimited ? '' : '<a class="button dash-buy" href="/pricing?pack=minutes" data-pack="minutes">Buy 100 minutes · €5</a>'}` : ''}<button class="link dash-link" data-action="settings-tab" data-tab="usage">Usage details</button></div></div>
          ${plan ? `<ul class="dash-includes" aria-label="Included in your plan">
            <li>${esc(plan.export === '4K' ? '4K' : plan.export)} exports</li>
            <li>${plan.watermark ? 'Relio watermark on exports' : 'No watermark'}</li>
            <li>${plan.live_channels} Live channel${plan.live_channels === 1 ? '' : 's'} at once</li>
            <li>${plan.live_hours} Live hours a month</li>
          </ul>` : ''}
        </div>
        <div class="dash-stats">
          <div class="dash-head"><strong class="dash-title">Your Shorts</strong><button class="link" data-action="settings-tab" data-tab="overview">Export history →</button></div>
          <div class="dash-stat-row">
            <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></span><b id="stat-exports">—</b><span>Exports</span></div>
            <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 9l3 2-3 2Z"/></svg></span><b id="stat-shorts">—</b><span>Shorts made</span></div>
            <div><span class="row-icon sky" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg></span><b id="stat-minutes">—</b><span>Minutes of Shorts</span></div>
          </div>
        </div>
      </div>
      <h3 class="group-label">Account</h3>`;
    body = !email ? `<div class="set-group"><div class="set-row"><span class="who"><span class="avatar" aria-hidden="true">?</span><span><strong>Not signed in</strong><span class="muted small">Sign in to save your projects and stats.</span></span></span></div></div>` : `${dash}
      <form id="profile-form" class="set-group">
        <div class="set-row"><span class="who"><span class="avatar" aria-hidden="true">${initial}</span><span><strong>${esc(email)}</strong><span class="muted small">Signed in</span></span></span></div>
        <div class="set-row profile-fields-row">
          <label><span>Name</span><input name="name" maxlength="60" autocomplete="name"></label>
          <label><span>Username</span><span class="at-input"><span>@</span><input name="username" maxlength="21" spellcheck="false" autocapitalize="none" placeholder="choose one"></span></label>
          <button class="button primary profile-save" disabled>Save</button>
          <span id="profile-status" class="muted small" role="status"></span>
        </div>
        <div class="set-row"><span><strong>Password</strong><span id="password-note" class="muted small" role="status">We email you a link to choose a new one.</span></span>
          <button type="button" class="button ghost" data-action="change-password">Change password</button></div>
      </form>
      <div class="set-group danger-zone">
        <div class="set-row"><span><strong>Sign out</strong><span class="muted small">Leave your account on this device. Your projects stay saved.</span></span>
          <button class="button ghost danger-outline" data-action="signout">Sign out</button></div>
        <div class="set-row"><span><strong>Delete account</strong><span id="delete-account-note" class="muted small" role="alert">Removes your projects, Shorts, stats and cloud videos for good. We email you a code first.</span></span>
          <button class="button ghost danger" data-action="delete-account">Delete account</button></div>
      </div>`;
    body += `<h3 class="group-label">Language</h3>
      <div class="set-group"><div class="set-row"><span><strong>Language</strong><span class="muted small">Relio remembers your choice on this device.</span></span><span data-lang-slot></span></div></div>`;
  }
  // One page: the dashboard is Settings itself; usage, plans and export history open from its cards, with a way back.
  // Sub-pages show where they are in the title bar: Settings › Plan, with Settings leading back.
  if (tab !== 'account') $('#screen-title').innerHTML = `<button class="crumb" data-action="settings-tab" data-tab="account">Settings</button><span class="crumb-sep" aria-hidden="true">›</span>${title}`;
  $('#app').innerHTML = `<section class="settings-layout settings-page">
    <div class="settings-content">${body}</div></section>`;
  if (window.relioI18n) $('#app [data-lang-slot]')?.append(window.relioI18n.switcher());
  $('#promo-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code').trim();
    if (!code) return;
    const { error } = await db().rpc('redeem_promo', { p_code: code });
    $('#promo-status').textContent = error ? error.message : 'Promo code added. Your allowance is updated.';
    if (!error) { await refreshUsage(); showSettings('usage'); }
  });
  if (state.session && (tab === 'overview' || tab === 'account')) fillAccountData(tab);
  if (state.session && tab === 'account') fillProfile();
  if (tab === 'usage' && email) fillCloudVideo();
  if (state.session && tab === 'plan') fillPurchases();
}

// The monthly plans above the current one, bought on /pricing?plan=<id> (which opens that plan's checkout).
function planCards(plan) {
  if (!PLANS_ON) return '';
  const tiers = window.PRISM_TIERS ?? [];
  const at = tiers.findIndex((t) => t.name === plan?.name);
  const higher = tiers.slice(at + 1);
  if (!higher.length) return '';
  return `<h3 class="group-label">${at < 0 ? 'Choose a plan' : 'Upgrade your plan'}</h3>
      <div class="plan-offers">${higher.map((t) => `<div class="box plan-offer${t.badge ? ' popular' : ''}">
          <div class="plan-offer-top"><strong>${esc(t.name)}</strong>${t.badge ? `<span class="popular-tag">${esc(t.badge)}</span>` : ''}</div>
          <div class="plan-offer-price"><b>${esc(t.price.replace(/\.00$/, ''))}</b><span class="muted small">/ month</span></div>
          <ul>${t.features.slice(0, 3).map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          <a class="button ${t.badge ? 'primary' : ''}" href="/pricing?plan=${encodeURIComponent(t.id)}" data-plan="${esc(t.id)}">${at < 0 ? 'Get' : 'Switch to'} ${esc(t.name)}</a></div>`).join('')}</div>
      <p class="muted small plan-offers-note">Monthly, cancel anytime. <a href="/pricing">Compare all plans</a></p>`;
}

const planPrice = (plan) => (window.PRISM_TIERS ?? []).find((tier) => tier.name === plan?.name)?.price ?? '';

/** Settings › Plan: what this account bought through WayForPay (plans, upgrades and packs), newest first (api/pay.js). */
async function fillPurchases() {
  const host = $('#purchases');
  if (!host) return;
  const response = await fetch('/api/pay?action=history', { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}` } }).catch(() => null);
  const purchases = (await response?.json().catch(() => null))?.purchases;
  if (!$('#purchases')) return; // the person moved on
  if (!Array.isArray(purchases)) { host.innerHTML = '<p class="muted small">Couldn’t load your purchases. Open this page again to retry.</p>'; return; }
  if (!purchases.length) { host.innerHTML = '<p class="muted small">No purchases yet. Monthly renewals appear on the receipts WayForPay emails you.</p>'; return; }
  host.innerHTML = `<div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">What</th><th scope="col">Amount</th></tr></thead><tbody>${purchases.map((p) =>
    `<tr><td>${esc(new Date(p.at).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }))}</td><td>${esc(p.what)}</td><td>€${esc(Number(p.amount).toFixed(2))}</td></tr>`).join('')}</tbody></table></div>
    <p class="muted small">Monthly renewals are charged automatically; WayForPay emails a receipt for each one.</p>`;
}

/** Name and username (profiles table): filled in, then saved on Save. Usernames are unique; the database has the last word. */
async function fillProfile() {
  const account = userId();
  const form = $('#profile-form');
  if (!form) return;
  const { data, error } = await db().from('profiles').select('display_name, username').maybeSingle();
  if (!form.isConnected || userId() !== account) return;
  const status = $('#profile-status'), save = form.querySelector('.profile-save');
  if (error) { status.textContent = 'Your profile couldn’t load. Try again later.'; return; }
  form.elements.name.value = data?.display_name ?? '';
  form.elements.username.value = data?.username ?? '';
  if (data?.display_name) $('.who strong').textContent = data.display_name;
  if (data?.username) $('.who .muted').textContent = `@${data.username} · ${state.session.user.email}`;
  form.addEventListener('input', () => {
    const username = form.elements.username.value.trim().replace(/^@/, '').toLowerCase();
    if (form.elements.username.value !== username) form.elements.username.value = username;
    const valid = /^[a-z0-9_]{3,20}$/.test(username) && form.elements.name.value.trim();
    status.textContent = username && !/^[a-z0-9_]{3,20}$/.test(username) ? '3–20 letters, numbers or _' : '';
    save.disabled = !valid;
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (userId() !== account || !form.isConnected) return;
    save.disabled = true;
    status.textContent = 'Saving…';
    const username = form.elements.username.value, display_name = form.elements.name.value.trim();
    const { error: failed } = await db().from('profiles').update({ display_name, username }).eq('user_id', account);
    if (userId() !== account || !form.isConnected) return;
    status.textContent = !failed ? 'Saved.' : /duplicate|unique/i.test(failed.message) ? `@${username} is taken. Try another.` : 'Couldn’t save. Try again.';
    if (!failed) { $('.who strong').textContent = display_name; $('.who .muted').textContent = `@${username} · ${state.session.user.email}`; }
    else save.disabled = false;
  });
}

/** Loads what the dashboard used to show. Each piece fills in when it arrives, and is dropped if the person has moved to another tab. */
async function fillAccountData(tab) {
  const account = userId();
  const current = () => userId() === account && state.screen === 'settings' && state.settingsTab === tab;
  const text = (id, value) => { const el = $(id); if (el && current()) el.textContent = value; };
  try {
    const totals = await loadExports();
    if (!current()) return;
    text('#stat-exports', count.format(totals.exports));
    text('#stat-shorts', count.format(totals.shorts));
    text('#stat-minutes', (totals.seconds / 60).toLocaleString(undefined, { maximumFractionDigits: 1 }));
    if (totals.exports === 0 && $('.history-empty')) { $('.history-empty').hidden = false; $('.history-table').hidden = true; }
    text('#stats-note', totals.exports === 0 ? ''
      : tab !== 'account' && totals.exports > 50 ? 'Showing your latest 50 exports. The numbers above include your full history.' : '');
    const rows = $('#export-rows');
    if (rows) {
      const quality = { uhd: '4K', full: 'Full', compact: 'Compact', small: 'Small' };
      rows.innerHTML = totals.latest.map((row) => `<tr><td title="${esc(new Date(row.created_at).toLocaleString())}">${esc(new Date(row.created_at).toLocaleDateString(LOCALE, { year: 'numeric', month: 'short', day: 'numeric' }))}</td>
        <td class="num">${count.format(row.short_count)}</td><td class="num">${lengthText(row.seconds)}</td><td>${esc(quality[row.quality] ?? row.quality)}</td></tr>`).join('');
    }
  } catch (error) {
    text('#stats-note', `Couldn’t load your stats. ${error?.message || 'Try again in a moment.'}`);
  }
}

// MARK: Projects and media

// Shorter videos rarely hold a whole story worth a Short, and an empty result reads as a broken app.
const MIN_VIDEO_SECONDS = 3 * 60;

async function importMedia(project, file, isCurrent = () => true) {
  const source = await openSource(file);
  if (source.duration > 600 * 60) {
    source.input.dispose();
    throw new Error('Choose a video up to 10 hours long.');
  }
  if (source.duration < MIN_VIDEO_SECONDS) {
    source.input.dispose();
    throw new Error(`This video is ${clock(source.duration)} long. Relio needs at least ${MIN_VIDEO_SECONDS / 60} minutes of video to find Shorts in it.`);
  }
  const media = {
    id: uuid(), name: file.name, mime: file.type, size: file.size, lastModified: file.lastModified, duration: source.duration,
    width: source.width, height: source.height, hasAudio: source.hasAudio, contentHash: null, thumbnail: null,
    created: new Date().toISOString(),
  };
  media.thumbnail = await thumbnail(source, Math.min(1, source.duration / 2)).catch(() => null);
  if (!isCurrent()) { source.input.dispose(); throw new DOMException('Import cancelled.', 'AbortError'); }
  try { await store.saveFile(media.id, file); }
  catch (error) { source.input.dispose(); throw error; }
  if (!isCurrent()) {
    source.input.dispose();
    await store.deleteFile(media.id);
    throw new DOMException('Import cancelled.', 'AbortError');
  }
  project.media.push(media);
  state.sources.set(media.id, source);
  return media;
}

async function openProject(id, shortPart = null) {
  const account = userId();
  try {
    const project = await store.loadProject(id);
    if (userId() !== account) return;
    if (project && !isMine(project)) return showHome();
    if (!project) return showHome();
    const missing = [];
    for (const media of project.media) if (!(await store.hasFile(media.id))) missing.push(media);
    if (userId() !== account) return;
    if (missing.length) return attachVideo(project, missing[0], shortPart);
    state.project = project;
    // An address like .../short-3 opens that Short; otherwise the first one.
    const wanted = /^short-(\d+)$/.exec(shortPart ?? '')?.[1];
    state.selectedId = (wanted && project.segments[Number(wanted) - 1] ? project.segments[Number(wanted) - 1] : project.segments[0])?.id ?? null;
    state.undo = [];
    for (const media of project.media) await sourceFor(media).catch(() => null);
    if (state.project !== project || userId() !== account) return;
    renderEditor();
    if (state.selectedId) selectShort(state.selectedId);
  } catch (error) {
    // A click must never end in silence: whatever stopped the project from opening is shown.
    console.error('Opening the project failed:', error);
    showError('Couldn’t open this project', error?.message || 'Something went wrong. Try again, or choose the video file again.');
  }
}

/** A project made on another device has no video here yet: choose the same file again. It is checked against the fingerprint saved with the project. */
async function attachVideo(project, media, shortPart, note = '') {
  // The video is in the account's cloud: fetch it straight from the click, without leaving the screen the person is on.
  if (media.cloud?.uploaded && userId()) return fetchFromCloud(project, media, shortPart);
  await showHome(state.homeView);
  const minutes = Math.round(media.duration / 6) / 10;
  openDialog(`<div class="stack"><h2>Add the video to this device</h2>
    <p>“${esc(project.title)}” was made on another device, and its video isn’t here yet. Choose <strong translate="no">${esc(media.name)}</strong> (${minutes} min) again to open it. The video stays on this device only.</p>
    <label class="button primary attach">Choose the video<input id="attach" type="file" accept="video/*" hidden></label>
    <p id="attach-status" class="muted small" role="status">${esc(note)}</p>
    <div class="row end"><button class="button ghost" data-action="close">Cancel</button></div></div>`);
  $('#attach').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const status = $('#attach-status');
    status.textContent = 'Checking the video…';
    try {
      const source = await openSource(file);
      if (!(await sameVideo(media, file))) {
        status.textContent = 'That isn’t the same video this project was made from. Choose the original file.';
        event.target.value = '';
        return;
      }
      await store.saveFile(media.id, file);
      state.sources.set(media.id, source);
      closeDialog();
      openProject(project.id, shortPart);
    } catch (error) {
      status.textContent = 'That file can’t be read as a video. Choose the original file.';
    }
  });
}

let downloadAbort = null, lastDownload = null;
/** The project's video is in the account's cloud storage: download it once, then it is kept on this device and the project opens by itself. */
async function fetchFromCloud(project, media, shortPart) {
  const account = userId();
  if (!account || !isMine(project)) return;
  const controller = new AbortController();
  downloadAbort = controller;
  lastDownload = { project, media, shortPart };
  openDialog(`<div class="stack"><h2>Opening “${esc(project.title)}”</h2>
    <p>Downloading <strong translate="no">${esc(media.name)}</strong> (${bytes(media.size)}) from your account. It opens as soon as it is here, and stays on this device afterwards.</p>
    <div class="bar"><div id="dl-bar" style="width:0%"></div></div><p id="dl-text" class="muted small" role="status" aria-live="polite">Starting…</p>
    <div class="row end"><button class="button ghost" data-action="close">Cancel</button></div></div>`);
  try {
    const blob = await downloadVideo({
      token: accountToken(account), mediaId: media.cloud.key ?? media.id, type: media.mime || 'video/mp4', size: media.size, signal: controller.signal,
      onProgress: (fraction, rate) => {
        const bar = $('#dl-bar');
        if (!bar) return;
        bar.style.width = `${Math.round(fraction * 100)}%`;
        const speed = rate?.bytesPerSecond ? ` · ${bytes(rate.bytesPerSecond)}/s` : '';
        const left = rate?.remainingSeconds && Number.isFinite(rate.remainingSeconds) ? ` · about ${Math.max(1, Math.round(rate.remainingSeconds))} s left` : '';
        $('#dl-text').textContent = `${Math.round(fraction * 100)}% of ${bytes(media.size)}${speed}${left}`;
      },
    });
    controller.signal.throwIfAborted();
    const file = new File([blob], media.name, { type: blob.type, lastModified: media.lastModified });
    const source = await openSource(file);
    if (controller.signal.aborted || userId() !== account) { source.input.dispose(); return; }
    await store.saveFile(media.id, file);
    if (controller.signal.aborted || userId() !== account) { source.input.dispose(); return; }
    state.sources.set(media.id, source);
    downloadAbort = null;
    closeDialog();
    openProject(project.id, shortPart);
  } catch (error) {
    if (controller.signal.aborted || userId() !== account) return;
    downloadAbort = null;
    // Usually a dropped connection: offer another try first, and the file on this device as the fallback.
    openDialog(`<div class="stack"><h2>The video didn’t download</h2>
      <p>${esc(error.message || 'The connection stopped.')}${/try again\.?$/i.test(error.message || '') ? '' : ' Check your connection and try again.'}</p>
      <div class="row end"><button class="button ghost" data-action="choose-instead">Choose the file instead</button>
        <button class="button primary" data-action="retry-download">Try again</button></div></div>`);
  }
}

// MARK: Videos in the cloud (upload after sync, removal, and the sidebar progress)

// uploadProblem: why the last upload stopped, shown in Settings › Usage so a stalled upload isn't invisible.
let uploading = false, videoBlock = null, uploadProblem = null, uploadController = null;
function showUpload(text, fraction = 0) {
  const box = $('#upload-status');
  if (!box) return;
  box.hidden = text === null;
  if (text !== null) { $('#upload-text').textContent = `${text} · ${Math.round(fraction * 100)}%`; $('#upload-bar').style.width = `${Math.round(fraction * 100)}%`; }
}

/** Sends each video that is on this device and has never been sent, one at a time. A video is stored once under its fingerprint, so a
 * second project with the same file just links to it. A video that was too big, that the person chose not to make room for, or that
 * was later removed to make room stays on its devices and is not sent again. */
async function uploadPending() {
  if (uploading || videoBlock || !userId()) return;
  const account = userId(), token = accountToken(account);
  const controller = new AbortController();
  uploadController = controller;
  uploading = true;
  try {
    await shareDuplicates(account);
    for (const project of (await store.listProjects()).filter(isMine)) {
      for (const media of project.media) {
        controller.signal.throwIfAborted();
        if (media.cloud) continue;
        const file = await store.loadFile(media.id);
        if (!file) continue;
        if (!media.contentHash) await ensureHashes(project);
        const key = media.contentHash ?? media.id;
        const twin = (await store.listProjects()).filter(isMine).flatMap((p) => p.media)
          .find((m) => m.id !== media.id && m.contentHash && m.contentHash === media.contentHash && m.cloud?.uploaded);
        controller.signal.throwIfAborted();
        if (twin) { await setCloud(project.id, media.id, { uploaded: true, bytes: file.size, key: twin.cloud.key ?? twin.id }, account); continue; }
        const label = `Uploading “${media.name}”`;
        showUpload(label, 0);
        try {
          const { evicted } = await uploadVideo({
            token, signal: controller.signal, media: { ...media, id: key }, file, onProgress: (fraction) => { if (userId() === account) showUpload(label, fraction); },
            askRoom: (evict, cap) => askRoom(media, file, evict, cap, account),
          });
          controller.signal.throwIfAborted();
          await markRemoved(evicted, account);
          await setCloud(project.id, media.id, { uploaded: true, bytes: file.size, key }, account);
          uploadProblem = null;
        } catch (error) {
          if (!(error instanceof CloudVideoError) || controller.signal.aborted) throw error;
          await markRemoved(error.evicted, account);
          if (error.kind === 'too_big') await setCloud(project.id, media.id, { tooBig: true }, account);
          else if (error.kind === 'declined') await setCloud(project.id, media.id, { declined: true }, account);
          else throw error;
        }
      }
    }
  } catch (error) {
    if (controller.signal.aborted || userId() !== account) return;
    if (error instanceof CloudVideoError && error.kind === 'unavailable') videoBlock = error;
    else { console.warn('Video upload paused:', error); uploadProblem = error?.message || String(error); setTimeout(uploadPending, 60_000); }
  } finally {
    uploading = false;
    uploadController = null;
    showUpload(null);
    if ($('#cloud-video-text')) fillCloudVideo();
    if (userId() && userId() !== account) uploadPending();
  }
}

/** Earlier uploads stored each project's copy separately: projects with the same video now share one stored copy, and the extra
 * copies are removed from the cloud. */
async function shareDuplicates(account = userId()) {
  const byHash = new Map();
  for (const project of (await store.listProjects()).filter(isMine)) {
    for (const media of project.media) {
      if (!media.cloud?.uploaded || !media.contentHash) continue;
      if (!byHash.has(media.contentHash)) byHash.set(media.contentHash, []);
      byHash.get(media.contentHash).push({ project, media });
    }
  }
  let extra = false;
  for (const uses of byHash.values()) {
    if (userId() !== account) return;
    const keys = [...new Set(uses.map(({ media }) => media.cloud.key ?? media.id))];
    if (keys.length < 2) continue;
    for (const { project, media } of uses) if ((media.cloud.key ?? media.id) !== keys[0]) await setCloud(project.id, media.id, { ...media.cloud, key: keys[0] }, account);
    if (userId() !== account) return;
    for (const key of keys.slice(1)) store.rememberDeletion('videos', `${account}/${key}`);
    extra = true;
  }
  if (extra) await removePendingVideos();
}

/** Records what happened to a project's video in the cloud; sync tells the other devices. */
async function setCloud(projectId, mediaId, cloud, account = userId()) {
  await store.saveMediaCloud(projectId, mediaId, cloud, (record) => Boolean(account) && userId() === account && (!record.owner || record.owner === account));
}

/** Videos removed to make room: their projects remember it, so no device waits for them or sends them again. */
async function markRemoved(keys = [], account = userId()) {
  if (!keys.length || userId() !== account) return;
  for (const project of (await store.listProjects()).filter(isMine)) {
    for (const media of project.media) if (media.cloud?.uploaded && keys.includes(media.cloud.key ?? media.id)) await setCloud(project.id, media.id, { removed: true }, account);
  }
}

/** The warning before old videos are deleted from the cloud. Resolves true (delete them), false (keep them) or null (ask later). */
let dialogAnswer = null;
async function askRoom(media, file, evict, cap, account = userId()) {
  if (userId() !== account || state.dialog || state.task) return null;
  const names = new Map();
  // Stored copies are named by fingerprint; every project that uses one is listed.
  for (const project of (await store.listProjects()).filter(isMine)) {
    for (const m of project.media) {
      if (!m.cloud?.uploaded) continue;
      const key = m.cloud.key ?? m.id;
      names.set(key, names.has(key) ? `${names.get(key)}, ${project.title}` : `${project.title} · ${m.name}`);
    }
  }
  if (userId() !== account || state.dialog || state.task) return null;
  return new Promise((resolve) => {
    openDialog(`<div class="stack"><h2>Not enough cloud space</h2>
      <p>Your cloud space is ${bytes(cap)}. To keep <strong translate="no">${esc(media.name)}</strong> (${bytes(file.size)}) in the cloud, Relio has to delete your oldest videos from it:</p>
      <ul class="evict-list">${evict.map((v) => `<li><span>${esc(names.get(v.mediaId) ?? 'An older video')}</span><span class="muted small">${bytes(v.bytes)}</span></li>`).join('')}</ul>
      <p class="muted small">Only the cloud copies are deleted. Projects stay, and devices that already have these videos keep them; other devices will need the file again.</p>
      <div class="row end"><button class="button ghost" id="room-keep">Keep them</button><button class="button primary" id="room-delete">Delete them and upload</button></div></div>`);
    dialogAnswer = resolve;
    const answer = (value) => { dialogAnswer = null; closeDialog(); resolve(value); };
    $('#room-keep').addEventListener('click', () => answer(false));
    $('#room-delete').addEventListener('click', () => answer(true));
  });
}

async function removePendingVideos() {
  const account = userId(), token = accountToken(account);
  const mine = [...store.pendingDeletes('videos')].filter((entry) => entry.startsWith(`${account}/`));
  if (!mine.length) return;
  // A stored video that another project still uses stays.
  const inUse = new Set((await store.listProjects()).filter(isMine).flatMap((p) => p.media).filter((m) => m.cloud?.uploaded).map((m) => m.cloud.key ?? m.id));
  const gone = mine.filter((entry) => !inUse.has(entry.split('/').pop()));
  try {
    if (gone.length) await removeVideos({ token, mediaIds: gone.map((entry) => entry.split('/').pop()) });
    if (userId() !== account) return;
    store.deletionReached('videos', mine);
  } catch (error) {
    if (error instanceof CloudVideoError && error.kind === 'unavailable') return;
    console.warn('Cloud video removal will retry:', error);
  }
}

/** Settings > Usage: how much cloud video space is used, or why uploads are stopped. */
async function fillCloudVideo() {
  const account = userId();
  const text = $('#cloud-video-text');
  if (!text) return;
  $('#retry-upload').hidden = !videoBlock;
  if (videoBlock) { text.textContent = videoBlock.message; return; }
  try {
    const { used, cap } = await cloudUsage({ token: accountToken(account) });
    if (userId() !== account || !text.isConnected) return;
    // Videos that stay on this device only, and why, so a missing upload is never a mystery.
    const media = (await store.listProjects()).filter(isMine).flatMap((p) => p.media);
    if (userId() !== account || !text.isConnected) return;
    const local = media.filter((m) => !m.cloud?.uploaded);
    const why = (m) => m.cloud?.tooBig ? 'bigger than your cloud space' : m.cloud?.declined ? 'you kept older videos instead' : uploading ? 'uploading now' : 'waiting to upload';
    const notes = local.map((m) => `“${m.name}” stays on this device: ${why(m)}.`);
    if (uploadProblem) notes.unshift(`Upload paused: ${uploadProblem} Relio tries again every minute.`);
    text.textContent = `${bytes(used)} of ${bytes(cap)} used${notes.length ? ` · ${notes.join(' ')}` : ''}`;
    $('#cloud-video-bar').style.width = `${Math.min(100, cap ? used / cap * 100 : 0)}%`;
  } catch (error) {
    if (userId() === account && text.isConnected) text.textContent = error.message;
  }
}

/** The same file by its fingerprint; files too big to fingerprint (or never fingerprinted) are matched by size. */
async function sameVideo(media, file) {
  if (media.contentHash && file.size <= 1.5e9) return hex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())) === media.contentHash;
  return file.size === media.size;
}

// A cost lookup and cloud sync can ask for the same large file at once. Read and hash it only once.
const pendingHashes = new Map();
async function fingerprint(media, file) {
  if (media.contentHash) return media.contentHash;
  if (!pendingHashes.has(media.id)) {
    const work = file.arrayBuffer().then(buffer => crypto.subtle.digest('SHA-256', buffer)).then(hex)
      .finally(() => pendingHashes.delete(media.id));
    pendingHashes.set(media.id, work);
  }
  media.contentHash = await pendingHashes.get(media.id);
  return media.contentHash;
}

/** Gives every video of a project the fingerprint another device will check a re-added file against. */
async function ensureHashes(project) {
  for (const media of project.media) {
    if (media.contentHash || media.size > 1.5e9) continue;
    const file = await store.loadFile(media.id);
    if (!file) continue;
    await fingerprint(media, file);
    await store.patch('projects', project.id, (record) => { const m = record.media.find((x) => x.id === media.id); if (m) m.contentHash = media.contentHash; });
  }
}

async function sourceFor(media) {
  if (state.sources.has(media.id)) return state.sources.get(media.id);
  const account = userId();
  const file = await store.loadFile(media.id);
  if (!file) throw new Error(`The file for ${media.name} is missing from this browser. Import it again.`);
  const source = await openSource(file);
  if (userId() !== account) { source.input.dispose(); throw new Error('The signed-in account changed. Open the video again.'); }
  state.sources.set(media.id, source);
  return source;
}

async function persist() {
  const project = state.project;
  if (project) await store.saveProject(project, { isCurrent: () => state.project === project });
}

/** The video's name on Relio's server: its SHA-256 (the same value as on the Mac), else a hash of its name and length. */
async function serverKey(media) {
  if (media.contentHash) return media.contentHash;
  if (media.size <= 1.5e9) {
    const source = await sourceFor(media);
    return fingerprint(media, source.file);
  }
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${media.name}|${Math.round(media.duration)}`)));
}
/** The allowance fields every Relio AI request carries, for a video that isn't starting a run. */
async function usageFor(media, source) {
  return { video: await serverKey(media), minutes: source.duration / 60, day: localDay() };
}
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

// MARK: Making Shorts

async function makeShorts(media, options, shown) {
  if (state.task) return;
  if (options.region === 'custom' && !(options.customEnd > options.customStart && options.customEnd <= media.duration + 0.5)) {
    return showError('Choose a range inside the video', 'The end of the range must come after its start and fall inside the video.');
  }
  if (!state.session) return renderGate();
  const project = state.project;
  const task = beginTask('Checking your minutes…');
  const c = state.create;
  let quote;
  try {
    quote = await quoteAnalysis(db(), userId(), shown.key, media.duration);
  } catch {
    endTask(task);
    if (task.controller.signal.aborted || state.create !== c) return;
    return showError('Relio couldn’t check your usage right now', 'Try again in a moment.', 'temporary');
  }
  if (task.controller.signal.aborted || state.task !== task) return;
  endTask(task);
  if (state.project !== project || state.create !== c || c.media !== media) return;
  c.quote = quote;
  renderQuote(c);
  if (quote.cost > quote.left) {
    track('limit_reached');
    return showError('Not enough minutes', 'Check the updated cost and remaining minutes before trying again.', 'limit');
  }
  if (quote.runs > 0) return confirmRerun(media, options, { key: quote.key, minutes: media.duration / 60, check: { charge: quote.cost } });
  if (quote.cost !== shown.cost) {
    return showError('Your minute cost changed', 'Review the updated cost before making Shorts.');
  }
  return runShorts(media, options, quote.key, media.duration / 60);
}

function confirmRerun(media, options, usage) {
  openDialog(`
    <div class="stack">
      <h2>Use your minutes?</h2>
      <p>You’ve analyzed this video before. Analyzing it again uses <strong>${Math.floor(usage.check.charge)} min</strong> of your allowance.</p>
      <div class="row end">
        <button class="button ghost" data-action="close">Cancel</button>
        <button class="button primary" id="confirm-rerun">Use ${Math.floor(usage.check.charge)} min and make Shorts</button>
      </div>
    </div>`);
  $('#confirm-rerun').addEventListener('click', () => {
    closeDialog();
    track('reanalysis_started', { length: lengthBucket(usage.minutes) });
    runShorts(media, options, usage.key, usage.minutes);
  });
}

// A Retry reuses the run id, so the server doesn't count it as a new analysis of the video.
async function runShorts(media, options, key, minutes, run = uuid()) {
  if (state.task || !state.project) return;
  const account = userId();
  const project = state.project;
  let source;
  try { source = await sourceFor(media); }
  catch (error) {
    if (state.project === project && !state.task) reportGenerationError(error);
    return;
  }
  if (state.task || state.project !== project) return;
  const projectId = project.id;
  const task = beginTask('Preparing video analysis…', project);
  const usedRanges = project.segments.filter((s) => s.mediaId === media.id).map((s) => ({ start: s.start, end: s.start + s.duration }));
  const saved = project.transcripts?.[media.id] ?? null;
  const configuration = {
    accessToken: accountToken(),
    usage: { video: key, minutes, day: localDay(), run },
    onRetry: (message) => { if (state.task === task) setTask(message); },
  };
  let missed = 0, made = false, started = false, failed = null;
  const retry = (count) => runShorts(media, { ...options, count }, key, minutes, run);
  try {
    // The server refuses an over-limit run too; checking first spares a request that can't succeed.
    const { data: allowed } = await db().rpc('usage_allowed', { p_video: key, p_day: localDay(), p_minutes: minutes });
    if (task.controller.signal.aborted || state.task !== task || state.project !== project) return;
    if (allowed === false) throw new GeminiError('usageLimit', 429);
    track('analysis_started', { length: lengthBucket(minutes) });
    started = true;
    const results = await Shorts.analyze(source, configuration, {
      duration: options.duration, count: options.count, region: options.region, customStart: options.region === 'custom' ? options.customStart : null,
      customEnd: options.region === 'custom' ? options.customEnd : null, excluding: usedRanges, videoType: options.videoType, language: options.language, focus: options.focus, cachedTranscript: saved,
      signal: task.controller.signal,
      onTranscript: async (transcript) => {
        const isCurrent = () => state.task === task && !task.controller.signal.aborted && state.project === project;
        if (!isCurrent()) return;
        project.transcripts ??= {};
        project.transcripts[media.id] = transcript;
        await store.saveTranscript(projectId, media.id, transcript, isCurrent);
      },
      onMissed: (n) => { missed = n; },
      progress: (fraction, stage) => { if (state.task === task) setTask(stage, fraction); },
    });
    // Every Short flagged as music: sung lyrics, not speech, so there's nothing to caption.
    if (results.length > 0 && results.every((r) => r.warning === Shorts.MUSIC_NOTICE)) throw new GeminiError('musicVideo');
    const podcast = (r) => r.videoType === 'podcast';
    const created = [];
    for (const r of results) {
      const segment = {
        id: uuid(), mediaId: media.id, start: r.start, duration: r.duration, caption: '', isMuted: false, captionStart: 0, captionDuration: null,
        fitToFrame: r.fit, captions: r.captions, cropZoom: r.fit ? 1 : 1.08, cropPosition: 0.5, cropKeyframes: r.cropKeyframes,
        cropTrackingVersion: Framing.VERSION, speechWords: r.speechWords, score: r.score, suggestedTitle: r.title, selectionReason: r.reason,
        suggestedDescription: r.description, captionNotice: r.warning, videoType: r.videoType,
        captionStyle: options.captionStyle === 'none' ? 'auto' : options.captionStyle,
        // Captions whose timing couldn't be checked (often sung or music-heavy audio) stay hidden until the person turns them on.
        captionsHidden: options.captionStyle === 'none' || r.warning === Shorts.MUSIC_NOTICE,
        // A whole-frame Short (a vertical source, a screen) is never split into two halves.
        splitScreen: podcast(r) && !r.fit, captionPosition: podcast(r) && !r.fit ? 'middle' : 'bottom', captionSize: 'medium', captionAnimated: true,
      };
      if (segment.splitScreen) {
        setTask(`Relio AI · finding both speakers · Short ${created.length + 1} of ${results.length}`);
        segment.splitCenters = await Framing.findSplitCenters(source, r.start, r.duration, configuration, task.controller.signal).catch(() => null) ?? undefined;
      }
      created.push(segment);
    }
    if (task.cancelled || state.project?.id !== projectId) return;
    task.controller.signal.throwIfAborted();
    if (state.task !== task || state.project !== project) return;
    project.segments.push(...created);
    const committed = await store.saveProject(project, { isCurrent: () => state.project === project && state.task === task && !task.controller.signal.aborted });
    if (committed === false || state.task !== task || state.project !== project) { endTask(task); return; }
    made = true;
    track('analysis_finished', { length: lengthBucket(minutes) });
    track('clips_generated', { clips: created.length });
    endTask(task);
    state.selectedId = created[0].id;
    // On the games screen the player stays put: a banner on top of the game offers the Shorts.
    if (state.screen === 'games' && games) games.ready(created.length);
    else { closeGames(); renderEditor(); selectShort(state.selectedId); }
    // The finished Shorts are saved above; the ones Relio AI couldn't make are offered again instead of silently lost.
    if (missed > 0) {
      showError(`${missed} ${missed === 1 ? 'Short' : 'Shorts'} couldn’t be made`,
        `Relio AI couldn’t finish part of the video. Your ${plural(created.length, 'new Short')} ${created.length === 1 ? 'is' : 'are'} saved. Retry to make the rest.`,
        '', () => retry(missed));
    }
    await refreshUsage();
  } catch (error) {
    if (task.controller.signal.aborted) return;
    failed = failureReason(error);
    endTask(task);
    if (state.screen === 'games') leaveGames();
    reportGenerationError(error, () => retry(options.count));
  } finally {
    // Started but no Shorts saved: say why, so the funnel shows failures apart from people who cancelled.
    if (started && !made) track(failed ? 'analysis_failed' : 'analysis_cancelled', { length: lengthBucket(minutes), ...(failed ? { reason: failed } : {}) });
    // Abandoning a failed run refunds a repeat charge. A first reservation stays on the video,
    // so refresh the estimate for a retry without charging for that reservation twice.
    if (!made && account === userId()) db()?.rpc('my_abandon_run', { p_video: key, p_run: run }).then(() => {
      if (account !== userId()) return;
      if (state.screen === 'create' && state.create?.media === media && !state.task) checkQuote(state.create);
      return refreshUsage();
    }, () => {});
  }
}

function localDay() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** One of the reasons the analytics_events data check allows; mirrors reportGenerationError's cases. */
function failureReason(error) {
  const cause = error instanceof StageFailure ? error.underlying : error;
  if (cause instanceof GeminiError) {
    if (cause.failure === 'noStrongClips' || cause.failure === 'noDistinctClips') return 'no_clips';
    if (cause.failure === 'musicVideo') return 'music';
    if (cause.failure === 'signIn' || cause.status === 401 || cause.status === 403) return 'sign_in';
    if (cause.failure === 'usageLimit') return 'limit';
    if (cause.failure === 'request' && [429, 500, 502, 503, 504, 546].includes(cause.status)) return 'ai_busy';
    return 'ai_error';
  }
  return error instanceof ShortMakerError ? 'video' : 'other';
}

function reportGenerationError(error, retry) {
  const cause = error instanceof StageFailure ? error.underlying : error;
  if (cause instanceof GeminiError) {
    if (cause.failure === 'noStrongClips' || cause.failure === 'noDistinctClips') return showError('No Shorts found', cause.message);
    if (cause.failure === 'musicVideo') return showError('This is a music video', cause.message);
    if (cause.failure === 'signIn' || cause.status === 401 || cause.status === 403) return showError('Check your sign-in', cause.message);
    if (cause.failure === 'usageLimit') { track('limit_reached'); return showError('Not enough minutes', cause.message, 'limit'); }
    if (cause.failure === 'request' && [429, 500, 502, 503, 504, 546].includes(cause.status)) return showError('Relio AI is unavailable right now', cause.message, 'temporary', retry);
  }
  if (error instanceof ShortMakerError) return showError('Couldn’t make Shorts', error.message);
  showError('Couldn’t make Shorts', error instanceof StageFailure ? error.message : error?.message || 'Something went wrong. Your existing clips were kept.');
}

// MARK: Progress and dialogs

/** `project` is set while Shorts are being made for it: other tabs show it on Home, and a cancel discards it when it has no Shorts. */
function beginTask(stage, project = null) {
  const task = { stage, progress: null, controller: new AbortController(), cancelled: false, started: Date.now(), project };
  state.task = task;
  renderTask();
  announceTask(true);
  return task;
}
function setTask(stage, fraction = null) {
  if (!state.task) return;
  state.task.stage = stage;
  if (fraction !== null) state.task.progress = Math.max(state.task.progress ?? 0, fraction);
  if (fraction !== null) addSample(state.task.samples ??= [], Date.now(), state.task.progress);
  renderTask();
  announceTask();
}
function endTask(task) {
  if (state.task === task) state.task = null;
  if (task?.project) taskChannel?.postMessage({ type: 'done', projectId: task.project.id });
  renderTask();
}
/** Stops the running task. A project still without Shorts is deleted and Home opens, so a cancelled video leaves nothing behind. */
async function cancelTask({ goHome = true } = {}) {
  const task = state.task;
  if (!task) return;
  task.cancelled = true;
  task.controller.abort();
  endTask(task);
  const project = task.project;
  if (!project || project.segments.length > 0) { if (state.screen === 'games') leaveGames(); return; }
  closeGames();
  await store.deleteProject(project);
  releaseSources(project);
  requestSync(0);
  if (goHome) showHome();
}

// Games load only after an explicit request.
// The games fill the screen at /app/games; the progress card stays in the bottom-right corner.
let games = null;
async function showGames() {
  const task = state.task;
  const { mountGames } = await import('./games/panel.js').catch(() => ({}));
  // The run may have finished or been cancelled while the panel loaded.
  if (!mountGames || !task?.project || state.task !== task) return;
  closeGames();
  setScreen('games');
  setUrl('/app/games');
  $('#app').innerHTML = '<section class="games-screen"></section>';
  games = mountGames($('.games-screen'), {
    db, signedIn: () => Boolean(state.session),
    onView: () => { closeGames(); renderEditor(); selectShort(state.selectedId); },
    onHide: leaveGames,
  });
  renderTask();
}
function closeGames() { games?.close(); games = null; }
/** Back to the screen the run belongs to, without stopping it: the project when it has Shorts, else the Create screen. */
function leaveGames() {
  closeGames();
  if (state.project?.segments.length) { renderEditor(); if (state.selectedId) selectShort(state.selectedId); }
  else if (state.create?.project) { setScreen('create'); renderCreate(); }
  else showHome();
  renderTask();
}

/** Seconds left, from how far the task got in the time it has run. Null until there is enough to go on. */
/** Seconds left, from the recent speed (see eta.js), smoothed so the figure doesn't jump. Null until there is enough to go on. */
function secondsLeft(task) {
  const now = Date.now();
  const seconds = estimateLeft(task.samples ?? [], now, task.started, task.eta ?? null);
  task.eta = seconds == null ? null : { seconds, at: now };
  return seconds;
}
const leftText = (seconds) => seconds == null ? '' : seconds < 60 ? 'less than a minute left' : `about ${Math.round(seconds / 60)} min left`;

/** Asked before anything that would leave the screen while a task runs. Resolves true once the task is stopped. */
function confirmStop() {
  if (!state.task) return Promise.resolve(true);
  if (state.dialog) closeDialog();
  return new Promise((resolve) => {
    openDialog(`<div class="stack"><h2>Stop the process?</h2>
      <p>Relio is still working. If you leave now, it stops and ${state.task.project?.segments.length === 0 ? 'this video is removed from your projects' : 'the unfinished work is lost'}.</p>
      <div class="row end"><button class="button ghost" id="stop-keep">Keep working</button><button class="button primary" id="stop-leave">Stop and leave</button></div></div>`);
    dialogAnswer = () => resolve(false);
    const answer = async (stop) => { dialogAnswer = null; closeDialog(); if (stop) await cancelTask({ goHome: false }); resolve(stop); };
    $('#stop-keep').addEventListener('click', () => answer(false));
    $('#stop-leave').addEventListener('click', () => answer(true));
  });
}

// Shorts being made in one tab show on Home in the others, with how long is left.
const taskChannel = 'BroadcastChannel' in window ? new BroadcastChannel('relio-tasks') : null;
const remoteTasks = new Map(); // project id -> { stage, progress, left, at }
let lastAnnounced = 0;
function announceTask(now = false) {
  const task = state.task;
  if (!taskChannel || !task?.project || (!now && Date.now() - lastAnnounced < 1000)) return;
  lastAnnounced = Date.now();
  taskChannel.postMessage({ type: 'progress', projectId: task.project.id, progress: task.progress ?? 0, left: secondsLeft(task) });
}
// A quiet tab still says it's alive, so a closed or crashed one drops off Home.
setInterval(() => announceTask(true), 5000);
const remoteTask = (id) => { const t = remoteTasks.get(id); return t && Date.now() - t.at < 60_000 ? t : null; }; // background tabs (Safari) slow their timers: allow a minute of quiet
// Counts down between messages (a background tab may report only every few seconds); says "estimating" until there is a figure.
// On the project's poster, like a render queue: big percentage, time left, a bar along the bottom.
const makingOverlay = (t) => `<div class="making-overlay" role="status" aria-label="${esc(remoteText(t))}"><strong>${Math.round(t.progress * 100)}%</strong>
  <span>${esc(remoteText(t).split(' · ').at(-1))}</span><div class="making-bar"><div style="width:${Math.round(t.progress * 100)}%"></div></div></div>`;
const remoteText = (t) => {
  const left = t.left == null ? null : Math.max(0, t.left - (Date.now() - t.at) / 1000);
  return `Making Shorts · ${Math.round(t.progress * 100)}% · ${left == null ? 'estimating time left…' : leftText(left)}`;
};
taskChannel?.addEventListener('message', ({ data }) => {
  if (data.type === 'ask') return announceTask(true);
  if (data.type === 'progress') {
    const known = remoteTasks.has(data.projectId);
    remoteTasks.set(data.projectId, { ...data, at: Date.now() });
    if (state.screen !== 'home') return;
    const overlay = document.querySelector(`[data-project="${CSS.escape(data.projectId)}"] .making-overlay`);
    if (overlay) overlay.outerHTML = makingOverlay(remoteTasks.get(data.projectId));
    else if (!known) showHome(state.homeView); // a project this Home hasn't listed yet
  } else if (data.type === 'done') {
    remoteTasks.delete(data.projectId);
    if (state.screen === 'home') showHome(state.homeView);
  }
});
taskChannel?.postMessage({ type: 'ask' });

function renderTask() {
  const host = $('#progress');
  if (!host) return;
  const task = state.task;
  const creating = Boolean(task && state.screen === 'create');
  host.classList.toggle('analysis-progress', creating);
  const setup = $('#app .create');
  if (setup) setup.hidden = creating;
  host.hidden = !task;
  // The games panel sits just above the progress card.
  document.documentElement.style.setProperty('--progress-h', task ? `${host.offsetHeight + 12}px` : '0px');
  if (!task) return;
  // Export updates this every frame; rebuilding the card each time would swallow clicks on Cancel.
  if (!host.querySelector('.progress-card')) {
    host.innerHTML = `<div class="card progress-card" role="status">
      <h2>Making your Shorts</h2>
      <strong></strong>
      <div class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100"><div></div></div>
      <span class="muted small eta"></span>
      <div class="row progress-actions"><button class="button primary" data-action="games" hidden>Play while you wait</button>
      <button class="button ghost" data-action="cancel">Cancel</button></div>
    </div>`;
  }
  host.querySelector('strong').textContent = task.stage;
  if (task.progress == null) host.querySelector('.bar').removeAttribute('aria-valuenow');
  else host.querySelector('.bar').setAttribute('aria-valuenow', Math.round(task.progress * 100));
  host.querySelector('.bar > div').style.width = `${Math.round((task.progress ?? 0) * 100)}%`;
  host.querySelector('.eta').textContent = leftText(secondsLeft(task)) || 'Estimating time left…';
  host.querySelector('[data-action="games"]').hidden = !task.project || state.screen === 'games';
  document.documentElement.style.setProperty('--progress-h', `${host.offsetHeight + 12}px`);
}

let dialogOpener = null;
function dialogControls(host) {
  return [...host.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => !el.disabled && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
}
function trapDialogFocus(event, host) {
  if (event.key !== 'Tab') return;
  const controls = dialogControls(host);
  if (!controls.length) { event.preventDefault(); host.querySelector('[role="dialog"]')?.focus(); return; }
  const current = controls.indexOf(document.activeElement);
  if (current === -1 || (event.shiftKey && current === 0) || (!event.shiftKey && current === controls.length - 1)) {
    event.preventDefault();
    controls[event.shiftKey ? controls.length - 1 : 0].focus();
  }
}
function openDialog(html) {
  if (!state.dialog) dialogOpener = document.activeElement;
  state.dialog = html;
  const host = $('#dialog');
  host.hidden = false;
  host.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
  const sheet = host.querySelector('[role="dialog"]');
  const title = sheet.querySelector('h2');
  if (title) { title.id = 'dialog-title'; sheet.setAttribute('aria-labelledby', title.id); }
  (dialogControls(host)[0] ?? sheet).focus();
}
function closeDialog() {
  // A question closed without an answer (Esc, the backdrop) is asked again later.
  const pending = dialogAnswer;
  dialogAnswer = null;
  pending?.(null);
  downloadAbort?.abort();
  downloadAbort = null;
  state.dialog = null;
  $('#dialog').hidden = true;
  $('#dialog').innerHTML = '';
  const opener = dialogOpener;
  dialogOpener = null;
  if (opener?.isConnected) opener.focus();
}
function showError(title, message, kind = '', retry = null) {
  openDialog(`<div class="stack"><h2>${esc(title)}</h2><p>${esc(message)}</p>
    <div class="row end">${kind === 'limit' ? `<button class="button ghost" data-action="usage">Usage</button>${PLANS_ON ? '<a class="button ghost" href="/app/settings/plan">See plans</a><a class="button primary" href="/pricing?pack=minutes" data-pack="minutes">Buy 100 video minutes</a>' : ''}` : ''}${retry
      ? '<button class="button ghost" data-action="close">Not now</button><button class="button primary" id="dialog-retry">Retry</button>'
      : '<button class="button primary" data-action="close">OK</button>'}</div></div>`);
  $('#dialog-retry')?.addEventListener('click', () => { closeDialog(); retry(); });
}

// MARK: Editor

const mmss = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const sortedByScore = () => { try { return localStorage.getItem('prism-sort') === 'score'; } catch { return false; } };
function toggleSort() {
  const on = !sortedByScore();
  try { localStorage.setItem('prism-sort', on ? 'score' : 'clips'); } catch { /* the choice just isn't remembered */ }
  renderBin();
}

function renderEditor() {
  const project = state.project;
  setScreen('editor');
  const shortNumber = project.segments.findIndex((s) => s.id === state.selectedId) + 1;
  // Choosing another Short in the same project rewrites the address instead of adding a history entry.
  setUrl(projectPath(project) + (shortNumber ? `/short-${shortNumber}` : ''), location.pathname.startsWith(projectPath(project)));
  $('#export-button').disabled = project.segments.length === 0;
  $('#app').innerHTML = `
    <section class="editor">
      <div class="panes">
        <aside class="bin" id="bin"></aside>
        <main class="stage" id="stage"></main>
        <aside class="inspector" id="inspector"></aside>
      </div>
    </section>`;
  renderBin();
  renderTask();
  renderInspector();
}

/** The Shorts as cards, as in the desktop app: first frame, score, length, title and where in the video it starts. The star lists them
 * best score first instead of in the order of the video. */
function renderBin() {
  const project = state.project, bin = $('#bin');
  if (!project || !bin) return;
  const byScore = sortedByScore();
  const media = project.media[0];
  const cards = Shorts.orderedShorts(project.segments, byScore).map((s) => {
    const number = project.segments.indexOf(s) + 1;
    const title = s.suggestedTitle || `${project.title} Short ${number}`;
    return `<div class="short-card ${s.id === state.selectedId ? 'on' : ''}">
        <button class="card-main" data-action="select" data-id="${s.id}">
          <span class="card-thumb"><img alt="" data-thumb="${s.id}">${s.score ? `<span class="badge-score">✦ ${s.score}</span>` : ''}
            <span class="card-meta"><span>▶ Short ${number}</span><span>${mmss(s.duration)}</span></span></span>
          <span class="card-title">${esc(title)}</span>
          <span class="card-sub">Starts at ${mmss(s.start)}</span>
        </button>
        <button class="card-remove" data-action="remove" data-id="${s.id}" aria-label="Remove Short ${number}" title="Remove">✕</button>
      </div>`;
  }).join('');
  bin.innerHTML = `
    <div class="shorts-head">
      <h3>Shorts <span class="count">${project.segments.length}</span></h3><span class="spacer"></span>
      ${cards ? `<button class="star" data-action="sort" aria-pressed="${byScore}" title="${byScore ? 'Best score first. Click for the order of the video' : 'In the order of the video. Click for best score first'}" aria-label="Sort by score">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.7 5.7 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3 1.2-6.2L3 9.5l6.3-.8Z"/></svg></button>
      ${media ? `<button class="create-more" data-action="make" data-id="${media.id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2 5.5L19.5 10 14 12l-2 5.5L10 12l-5.5-2L10 8.5ZM19 16v4m-2-2h4"/></svg>Create more</button>` : ''}` : ''}
    </div>
    ${cards ? `<p class="source-line">${project.segments.length} ${project.segments.length === 1 ? 'Short' : 'Shorts'} from ${project.media.length === 1 ? esc(media.name) : `${project.media.length} videos`}</p>
      <div class="short-grid">${cards}</div>` : `<div class="empty-shorts"><strong>No Shorts in this project</strong>
      <span class="muted small">Making them was stopped or didn’t finish. Make Shorts from this video, or delete the project.</span>
      <div class="row">${media ? `<button class="button primary" data-action="make" data-id="${media.id}">Make Shorts</button>` : ''}<button class="button ghost" data-action="delete-project">Delete project</button></div></div>`}`;
  fillThumbs();
}

/** A Short's picture is its first frame, drawn exactly as the preview draws it: the same layoutAt and drawFrame, so crop, Fit and
 * split screen look the same on the card and in the player. The cache key holds the layout itself, so changing it redraws the card.
 * Cards load theirs only when they scroll into view, and keep it. */
const shortThumbs = new Map();
async function shortThumb(segment) {
  const source = await sourceFor(state.project.media.find((m) => m.id === segment.mediaId));
  const bars = await letterbox(source, segment.start, segment.duration);
  const layout = layoutAt(segment, 0, source.width, source.height, bars).map((op) => [op.kind, ...[op.sx, op.sy, op.sw, op.sh, op.dx, op.dy, op.dw, op.dh].map(Math.round)]);
  const key = `${segment.mediaId}|${segment.start}|${JSON.stringify(layout)}`;
  if (shortThumbs.has(key)) return shortThumbs.get(key);
  const image = await frameImage(source, segment.start + 0.05);
  if (!image) return null;
  const canvas = new OffscreenCanvas(180, 320);
  const context = canvas.getContext('2d');
  context.scale(180 / 1080, 320 / 1920);
  drawFrame(context, { draw: (ctx, x, y, w, h) => ctx.drawImage(image, x, y, w, h) }, segment, source.width, source.height, 0, bars);
  const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }));
  shortThumbs.set(key, url);
  while (shortThumbs.size > 300) {
    const oldest = shortThumbs.keys().next().value;
    URL.revokeObjectURL(shortThumbs.get(oldest));
    shortThumbs.delete(oldest);
  }
  return url;
}

const thumbObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const img = entry.target;
    thumbObserver.unobserve(img);
    const segment = state.project?.segments.find((s) => s.id === img.dataset.thumb);
    if (segment) shortThumb(segment).then((url) => { if (url && img.isConnected) img.src = url; }).catch((error) => console.warn('Short thumbnail failed:', error));
  }
}, { rootMargin: '300px' });
function fillThumbs() {
  for (const img of document.querySelectorAll('img[data-thumb]')) thumbObserver.observe(img);
}

function selected() {
  return state.project?.segments.find((s) => s.id === state.selectedId) ?? null;
}

async function selectShort(id) {
  state.selectedId = id;
  renderEditor();
  const segment = selected();
  if (!segment) return;
  const media = state.project.media.find((m) => m.id === segment.mediaId);
  const token = ++state.previewToken;
  unmountPlayer();
  try {
    const source = await sourceFor(media);
    if (token !== state.previewToken) return;
    setStage(`<div id="player-host"></div><p id="track-note" class="muted small"></p>`);
    renderInspector();
    // Plays straight from the source file. When this browser can't play it, fall back to a rendered preview.
    mountPlayer($('#player-host'), segment, source, () => renderedPreview(segment, source, token), { watermark: !paidPlan() });
    // Framing is found while it plays; the player reads the Short's framing every frame, so it appears as soon as it is ready.
    if (segment.cropTrackingVersion !== Framing.VERSION || !segment.cropKeyframes) {
      const note = $('#track-note');
      note.textContent = 'Finding the subject…';
      retrack(segment, source).catch(() => {}).finally(() => { if (token === state.previewToken && note) note.textContent = ''; });
    }
  } catch (error) {
    if (token !== state.previewToken) return;
    setStage(`<p class="error">${esc(error.message || 'The Short could not be shown.')}</p>`);
  }
}

async function renderedPreview(segment, source, token) {
  if (token !== state.previewToken) return;
  unmountPlayer();
  setStage('<p class="muted">This browser can’t play the source video directly. Rendering a preview…</p>');
  try {
    const url = await preview(source, segment);
    if (token !== state.previewToken) return;
    setStage(`<video id="player" class="player" controls playsinline src="${url}"></video>`);
  } catch (error) {
    if (token === state.previewToken) setStage(`<p class="error">${esc(error.message || 'The preview could not be rendered.')}</p>`);
  }
}

function setStage(html) {
  const stage = $('#stage');
  if (stage) stage.innerHTML = html;
}

async function retrack(segment, source) {
  const project = state.project;
  if (!project?.segments.includes(segment)) return;
  const { start, duration, fitToFrame, cropZoom } = segment;
  const configuration = { accessToken: accountToken(), usage: await usageFor(project.media.find((m) => m.id === segment.mediaId), source) };
  if (state.project !== project) return;
  const keyframes = fitToFrame
    ? [{ time: 0, position: 0.5, preserveWholeFrame: true }, { time: duration, position: 0.5, preserveWholeFrame: true }]
    : await Framing.analyze(source, start, duration, cropZoom ?? 1.08, configuration, segment.captions ?? []);
  if (state.project !== project || !project.segments.includes(segment) || segment.start !== start || segment.duration !== duration || segment.fitToFrame !== fitToFrame || segment.cropZoom !== cropZoom) return;
  segment.cropKeyframes = keyframes;
  segment.cropTrackingVersion = Framing.VERSION;
  await store.saveProject(project, { isCurrent: () => state.project === project && project.segments.includes(segment) });
}

/** Keep each caption's text attached to its own timing. */
function captionTextFields(captions) {
  if (!captions.length) return '<p class="muted small">No captions yet. Use Regenerate subtitles to make them.</p>';
  return `<p class="muted small">Edit each caption below. Times are measured from the start of this Short.</p><div class="caption-lines">${captions.map((cue, index) =>
    `<label><span class="mono small">${mmss(cue.start)}–${mmss(cue.start + cue.duration)}</span><textarea data-field="captionText" data-cue-index="${index}" rows="2">${esc(cue.text)}</textarea></label>`).join('')}</div>`;
}

function setCaptionText(segment, index, value) {
  if (!Number.isInteger(index) || index < 0 || index >= (segment.captions ?? []).length) return false;
  segment.captions[index] = { ...segment.captions[index], text: value };
  return true;
}

function renderInspector() {
  const host = $('#inspector');
  if (!host) return;
  const segment = selected();
  if (!segment) { host.innerHTML = '<p class="muted small">Select a Short to edit it.</p>'; return; }
  const styleOptions = CAPTION_STYLES.map((s) => `<option value="${s}" ${s === (segment.captionStyle ?? 'classic') ? 'selected' : ''}>${STYLE_TITLES[s]}</option>`).join('');
  const choice = (field, values, fallback) => values.map((v) => `<option value="${v}" ${v === (segment[field] ?? fallback) ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('');
  host.innerHTML = `
    <div class="insp">
      <label>Title <input data-field="suggestedTitle" value="${esc(segment.suggestedTitle ?? '')}"></label>
      ${segment.captionNotice ? `<p class="notice small">${esc(segment.captionNotice)}</p>` : ''}
      <section class="insp-section">
        <h3>Captions</h3>
        <label class="check"><input type="checkbox" data-field="captionsHidden" ${segment.captionsHidden ? '' : 'checked'}> Show captions</label>
        <canvas class="style-preview wide" id="inspector-style" aria-label="Caption style preview"></canvas>
        <label>Style <select data-field="captionStyle">${styleOptions}</select></label>
        <div class="insp-pair">
          <label>Position <select data-field="captionPosition">${choice('captionPosition', ['top', 'middle', 'bottom'], 'bottom')}</select></label>
          <label>Size <select data-field="captionSize">${choice('captionSize', ['small', 'medium', 'large'], 'medium')}</select></label>
        </div>
        <label class="check"><input type="checkbox" data-field="captionAnimated" ${segment.captionAnimated ? 'checked' : ''}> Pop in new captions</label>
        ${captionTextFields(segment.captions ?? [])}
        <button class="link-button" data-action="regen-captions">Regenerate subtitles</button>
      </section>
      <details class="insp-section">
        <summary><h3>Picture and sound</h3></summary>
        <div class="stack">
        <label class="check"><input type="checkbox" data-field="splitScreen" ${segment.splitScreen ? 'checked' : ''}> Split screen (two speakers)</label>
        <label class="check"><input type="checkbox" data-field="fitToFrame" ${segment.fitToFrame ? 'checked' : ''}> Show the whole frame</label>
        <label class="check"><input type="checkbox" data-field="isMuted" ${segment.isMuted ? 'checked' : ''}> Mute audio</label>
        <label>On-screen text <input data-field="caption" value="${esc(segment.caption ?? '')}"></label>
        <button class="link-button" data-action="retrack">Re-track the subject</button>
        </div>
      </details>
      <div class="insp-actions">
        <button class="button primary" data-action="export-one">Export this Short</button>
        <button class="link-button danger" data-action="remove">Remove Short</button>
      </div>
    </div>`;
  stylePreview($('#inspector-style'), segment.captionStyle ?? 'classic');
}

/** Applies an edit to the selected Short: keeps an undo copy, saves, and re-renders the preview when the picture changed. */
async function edit(change, { rerender = true } = {}) {
  const project = state.project;
  const segment = selected();
  if (!segment) return;
  state.undo.push({ id: segment.id, before: JSON.stringify(segment) });
  if (state.undo.length > 50) state.undo.shift();
  await change(segment);
  if (state.project !== project || !project.segments.includes(segment)) return;
  await store.saveProject(project, { isCurrent: () => state.project === project && project.segments.includes(segment) });
  if (state.project !== project) return;
  if (rerender) selectShort(segment.id);
  else renderEditor();
}

async function removeShort(id) {
  const index = state.project.segments.findIndex((s) => s.id === id);
  if (index < 0 || !confirm('Remove this Short? You can undo this with Ctrl+Z.')) return;
  state.undo.push({ id, before: JSON.stringify(state.project.segments[index]) });
  state.project.segments.splice(index, 1);
  await persist();
  if (state.selectedId !== id) return renderBin();
  state.selectedId = Shorts.orderedShorts(state.project.segments, sortedByScore())[0]?.id ?? null;
  renderEditor();
  if (state.selectedId) selectShort(state.selectedId);
  else setStage('<p class="muted">Make Shorts from a video to start.</p>');
}

async function undo() {
  const last = state.undo.pop();
  if (!last) return;
  const index = state.project.segments.findIndex((s) => s.id === last.id);
  // An edit goes back to how it was; a removed Short comes back.
  if (index >= 0) state.project.segments[index] = JSON.parse(last.before);
  else { state.project.segments.push(JSON.parse(last.before)); state.selectedId = last.id; }
  await persist();
  renderEditor();
  selectShort(state.selectedId);
}

// MARK: Export

function openExportDialog(onlyId = null) {
  if (state.task || !state.project) return;
  const project = state.project;
  const list = project.segments.map((s, i) => `
    <label class="check"><input type="checkbox" name="pick" value="${s.id}" ${!onlyId || s.id === onlyId ? 'checked' : ''}>
      ${esc(s.suggestedTitle || `Short ${i + 1}`)} <span class="muted small">${clock(s.duration)}</span></label>`).join('');
  // shortcut: Safari reports HEVC encoding as hardware but runs it at ~4 frames/s (2.5 min per 20 s Short), so it isn't offered there; drop when Safari's HEVC gets fast.
  const safari = /Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Edg|CriOS|FxiOS/.test(navigator.userAgent);
  const qualities = Object.entries(EXPORT_QUALITIES).filter(([k]) => !(safari && k === 'compact') && (!freePlan() || k === 'small') && (k !== 'uhd' || paidPlan())).map(([k, q]) => `<option value="${k}">${q.title} — ${q.detail}</option>`).join('');
  openDialog(`
    <form id="export-form" class="stack">
      <h2>Export Shorts</h2>
      ${list}
      <label>Quality <select name="quality">${qualities}</select></label>
      <p class="muted small">Each Short downloads as an MP4.${freePlan() ? ' Free exports are 720p with the Relio watermark; <a href="/app/settings/plan">a plan</a> gives 1080p or 4K without it.' : ''}</p>
      <p id="export-status" class="muted small" role="status"></p>
      <div class="row end">
        <button type="button" class="button ghost" data-action="close">Cancel</button>
        <button class="button primary">Export</button>
      </div>
    </form>`);
  let submitting = false;
  $('#export-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting || state.task || state.project !== project) return;
    const form = event.currentTarget;
    const ids = [...form.querySelectorAll('input[name=pick]:checked')].map((i) => i.value);
    if (ids.length === 0) { $('#export-status').textContent = 'Choose at least one Short.'; return; }
    submitting = true;
    const submit = form.querySelector('button[type=submit], button:not([type])');
    submit.disabled = true;
    try {
      // Where the browser allows it, files go into a folder the person picks; otherwise they download one by one.
      let folder = null;
      if ('showDirectoryPicker' in window) {
        try { folder = await window.showDirectoryPicker({ id: 'prism-export', mode: 'readwrite', startIn: 'downloads' }); }
        catch (error) { if (error.name === 'AbortError') return; }
      }
      const quality = form.elements.quality.value;
      if (state.task || state.project !== project || !form.isConnected) return;
      closeDialog();
      await exportShorts(ids, quality, folder);
    } finally {
      submitting = false;
      submit.disabled = false;
    }
  });
}

const STALL_MS = 45_000;

async function exportShorts(ids, quality, folder = null) {
  if (state.task || !state.project || ids.length === 0) return;
  // The project is held from the start: the person may go Home while it exports, which clears the open project.
  const project = state.project;
  // Editing remains available during export; every file must use the settings chosen at submission.
  const segments = structuredClone(project.segments);
  const title = project.title;
  const account = userId();
  const task = beginTask('Exporting…');
  // Free exports are 720p; the choice is checked here too, not only in the dialog.
  if (freePlan()) quality = 'small';
  if (quality === 'uhd' && !paidPlan()) quality = 'full'; // 4K is for paid plans
  const settings = { ...exportSettings(quality), watermark: !paidPlan() };
  const seconds = [];
  let made = 0, failure = null, bookkeepingFailure = null;
  const signal = task.controller.signal;
  const progress = (stage, fraction) => { if (state.task === task) setTask(stage, fraction); };
  try {
    for (const [index, id] of ids.entries()) {
      signal.throwIfAborted();
      const segment = segments.find((s) => s.id === id);
      if (!segment) throw new Error('A selected Short no longer exists. Reopen Export and try again.');
      const media = project.media.find((m) => m.id === segment.mediaId);
      const source = await sourceFor(media);
      signal.throwIfAborted();
      const label = segment.suggestedTitle?.trim() || `${title} Short ${segments.indexOf(segment) + 1}`;
      progress(`Exporting ${index + 1} of ${ids.length} · ${label}`, index / ids.length);
      // A browser whose encoder or decoder stops answering would leave the export waiting forever; name the step instead.
      let lastStep = 'opening the video', lastActive = Date.now(), watchdog;
      const active = () => { lastActive = Date.now(); };
      const stalled = new Promise((_, reject) => {
        watchdog = setInterval(() => {
          if (Date.now() - lastActive < STALL_MS) return;
          task.controller.abort();
          reject(new Error(`The export stopped while ${lastStep} and made no progress for ${STALL_MS / 1000} seconds. Try 720p, or another browser.`));
        }, 1000);
      });
      const blob = await Promise.race([stalled, render(source, segment, {
        ...settings, quality, signal: task.controller.signal,
        metadata: { title: segment.suggestedTitle?.trim() ?? '', description: segment.suggestedDescription?.trim() ?? '' },
        step: (name) => { lastStep = name; active(); },
        progress: (fraction) => { lastStep = 'rendering the video'; active(); progress(`Exporting ${index + 1} of ${ids.length} · ${label}`, (index + fraction) / ids.length); },
      })]).finally(() => clearInterval(watchdog));
      signal.throwIfAborted();
      const base = await uniqueName(folder, safeName(label));
      signal.throwIfAborted();
      await saveFile(folder, blob, `${base}.mp4`, signal);
      seconds.push(segment.duration);
      made++;
      track('clip_exported', { quality });
    }
  } catch (error) {
    failure = error;
  } finally {
    if (made > 0) {
      try {
        const exported = await store.addExportCount(project.id, made);
        if (state.project?.id === project.id && exported !== null) state.project.exported = exported;
      } catch (error) { bookkeepingFailure = error; }
      // Stats only: it must not hold the progress card open after the files are already saved.
      if (userId() === account) recordExport(made, seconds.reduce((a, b) => a + b, 0), quality);
    }
  }
  // A cancelled task may have given way to another project or task while its file write settled.
  const showResult = state.task === task || (task.cancelled && !state.task && state.project?.id === project.id);
  endTask(task);
  if (!showResult) return;
  const partial = made > 0 ? `${made} of ${ids.length} Shorts saved before the export ${task.cancelled ? 'was cancelled' : 'stopped'}.` : '';
  const bookkeepingNote = bookkeepingFailure ? ' The files were saved, but the project’s export count and expiry timer could not be updated.' : '';
  if (failure || task.cancelled) {
    if (task.cancelled && made === 0) return;
    return showError(task.cancelled ? 'Export cancelled' : 'Couldn’t finish export',
      `${partial}${task.cancelled ? '' : ` ${failure?.message ?? ''}`}${bookkeepingNote}`.trim());
  }
  if (bookkeepingFailure) return showError('Files exported', `${made} Shorts saved.${bookkeepingNote}`);
  openDialog(`<div class="stack"><h2>Exported</h2>
    <p>${made} ${made === 1 ? 'Short' : 'Shorts'} ${folder ? `saved to the folder “${esc(folder.name)}”` : 'downloaded to your Downloads folder'}.</p>
    <div class="row end"><button class="button primary" data-action="close">OK</button></div></div>`);
}

/** A name that doesn't exist in the folder yet ("Title", then "Title 2"); downloads can't be checked, so the browser numbers those. */
async function uniqueName(folder, base) {
  if (!folder) return base;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} ${n}`;
    try { await folder.getFileHandle(`${candidate}.mp4`); } catch (error) {
      if (error.name === 'NotFoundError') return candidate;
      throw error;
    }
  }
}

async function saveFile(folder, blob, name, signal) {
  signal?.throwIfAborted();
  if (!folder) { download(blob, name); await new Promise((resolve) => setTimeout(resolve, 300)); return; }
  const handle = await folder.getFileHandle(name, { create: true });
  let writable;
  try {
    signal?.throwIfAborted();
    writable = await handle.createWritable();
    signal?.throwIfAborted();
    await writable.write(blob);
    signal?.throwIfAborted();
    await writable.close();
  } catch (error) {
    if (writable) await writable.abort().catch(() => {});
    // abort() discards the write, but the file create:true made stays behind empty; a cancelled export should leave nothing.
    if (folder.removeEntry) await folder.removeEntry(name).catch(() => {});
    throw error;
  }
}

async function recordExport(count, seconds, quality) {
  try {
    const { error } = await db().from('exports').insert({ user_id: userId(), short_count: count, seconds, quality });
    if (error) console.warn('Export statistics could not be saved.', error.code);
  } catch { console.warn('Export statistics could not be saved.'); }
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const safeName = (value) => value.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Short';

// MARK: Events

// Actions that leave the current screen; while a task runs they ask to stop it first.
const LEAVES = new Set(['home', 'open', 'open-folder', 'create', 'make', 'nav', 'signout']);
// MARK: Buying inside the app: plan and pack buttons open WayForPay's page here (the server signs the order); the
// links' /pricing?... address stays as the fallback. WayForPay comes back to /app/settings/plan or /usage.
document.addEventListener('click', async (event) => {
  const button = event.target.closest('a[data-plan],a[data-pack]');
  if (!button || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  if (button.dataset.busy) return;
  const tier = (window.PRISM_TIERS ?? []).find((t) => t.id === button.dataset.plan);
  const pack = button.dataset.pack === 'live' ? window.PRISM_LIVE_PACK : window.PRISM_PACK;
  const what = tier ? `${tier.name} for ${tier.price} a month` : button.dataset.pack === 'live' ? `${pack.hours} extra Live hours for ${pack.price}, this month only` : `${pack.minutes} extra video minutes for ${pack.price}, this month only`;
  if (tier) track('plan_selected');
  const same = tier && state.plan?.name === tier.name;
  if (same && !confirm(`Resubscribe to ${tier.name}? You pay ${tier.price} now and a new monthly period starts today, replacing the days left on your cancelled plan.`)) return;
  if (tier && !same && paidPlan() && !confirm(`Switch to ${tier.name}? You pay ${tier.price} now and a new monthly period starts today. Your current plan’s monthly charge stops.`)) return;
  if (!tier && !confirm(`Buy ${what}? Paid once, not a plan.`)) return;
  if (state.task && !(await confirmStop())) return;
  const token = await accessToken();
  if (!token) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
  button.dataset.busy = '1';
  const label = button.textContent;
  button.textContent = 'Opening payment…';
  try {
    const response = await fetch('/api/pay?action=checkout', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(tier ? { kind: 'plan', tier: tier.id } : { kind: button.dataset.pack === 'live' ? 'live' : 'minutes' }) }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok || !body?.url) throw new Error(body?.error || 'Couldn’t open the payment page. Please try again.');
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: body.url, acceptCharset: 'utf-8', hidden: true });
    for (const [name, value] of Object.entries(body.fields)) {
      for (const item of [value].flat()) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value: String(item) }));
    }
    document.body.append(form);
    track('checkout_opened');
    form.submit();
  } catch (error) {
    showError('Payment didn’t open', error.message);
  } finally {
    delete button.dataset.busy;
    button.textContent = label;
  }
});

document.addEventListener('click', async (event) => {
  const choice = event.target.closest('[data-create],[data-style],[data-type]');
  if (choice && state.create && state.task) return;
  if (choice && state.create) {
    if (choice.dataset.create) await createAction(choice.dataset.create);
    else {
      const selector = choice.dataset.style ? `[data-style="${choice.dataset.style}"]` : `[data-type="${choice.dataset.type}"]`;
      if (choice.dataset.style) state.create.style = choice.dataset.style; else state.create.videoType = choice.dataset.type;
      renderCreate();
      $(selector)?.focus();
    }
    return;
  }
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  if (state.task && LEAVES.has(action) && !(await confirmStop())) return;
  if (action === 'open' && remoteTask(target.dataset.id)) {
    return showError('Shorts are still being made', 'This video is being made in another tab. Open it when it’s done.');
  }
  if (action === 'close') closeDialog();
  else if (action === 'cancel') cancelTask();
  else if (action === 'delete-project') deleteProjectNow(state.project.id);
  else if (action === 'games') showGames();
  // The Live tour runs once by itself; only this setting starts it again.
  else if (action === 'home') showHome();
  else if (action === 'open') openProject(target.dataset.id);
  else if (action === 'retry-download' && lastDownload) fetchFromCloud(lastDownload.project, lastDownload.media, lastDownload.shortPart);
  else if (action === 'choose-instead' && lastDownload) attachVideo(lastDownload.project, { ...lastDownload.media, cloud: null }, lastDownload.shortPart);
  else if (action === 'project-menu') projectMenu(target.dataset.id, target);
  else if (action === 'folder-menu') folderMenu(target.dataset.id, target);
  else if (action === 'open-folder') showHome({ folderId: target.dataset.id });
  else if (action === 'new-folder') newFolder();
  else if (action === 'select') selectShort(target.dataset.id);
  else if (action === 'make') startCreate({ project: state.project, media: state.project.media.find((m) => m.id === target.dataset.id) });
  else if (action === 'create') startCreate();
  else if (action === 'nav') {
    const screen = target.dataset.screen;
    if (screen === 'home') showHome();
    else if (screen === 'create') startCreate();
    else if (screen === 'settings') showSettings();
    else if (screen === 'live') showLive();
    else if (screen === 'makeavideo') showMakeVideo();
  }
  else if (action === 'settings-tab') showSettings(target.dataset.tab);
  else if (action === 'manage-plan') {
    // Stops WayForPay's monthly charge; the plan stays until the month already paid for ends (api/pay.js).
    const note = $('#manage-note');
    const until = state.plan?.sub?.next_billed_at ? ` You keep it until ${new Date(state.plan.sub.next_billed_at).toLocaleDateString(LOCALE)}.` : '';
    if (!confirm(`Cancel your plan? Your card won’t be charged again.${until}`)) return;
    const response = await fetch('/api/pay?action=cancel', { method: 'POST', headers: { Authorization: `Bearer ${await accessToken()}` } }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (response?.ok) { await refreshUsage(); showSettings(state.settingsTab); return; }
    if (note) { note.hidden = false; note.textContent = body?.error || 'Couldn’t cancel your plan. Try again, or write to support@relioclips.com.'; }
  }
  else if (action === 'signout') {
    const { error } = await db().auth.signOut();
    // A session already ended on the server (expired, or a password change) still signs out here.
    if (error && /session missing|not found|invalid/i.test(error.message)) { await db().auth.signOut({ scope: 'local' }).catch(() => {}); setSession(null); renderGate(); }
    else if (error) showError('Couldn’t sign out', error.message);
  }
  else if (action === 'delete-account') deleteAccount();
  else if (action === 'change-password') changePassword();
  else if (action === 'theme') switchTheme(target.dataset.theme);
  else if (action === 'export-dialog') openExportDialog();
  else if (action === 'export-one') openExportDialog(state.selectedId);
  else if (action === 'retry-upload') { videoBlock = null; uploadPending(); showSettings('usage'); }
  else if (action === 'usage') { closeDialog(); showSettings('usage'); }
  else if (action === 'retrack') edit(async (s) => { s.cropKeyframes = null; await retrack(s, await sourceFor(state.project.media.find((m) => m.id === s.mediaId))); });
  else if (action === 'remove') removeShort(target.dataset.id ?? state.selectedId);
  else if (action === 'sort') toggleSort();
  else if (action === 'regen-captions') regenerateCaptions();
});

document.addEventListener('change', async (event) => {
  if (event.target.id === 'title' && state.project) {
    state.project.title = event.target.value.trim() || state.project.title;
    event.target.value = state.project.title;
    document.title = `${state.project.title} · Relio Clips`;
    await persist();
    setUrl(projectPath(state.project) + (location.pathname.match(/\/short-\d+$/)?.[0] ?? ''), true);
    return;
  }
  const field = event.target.dataset?.field;
  // Title and description save as you type (see the input listener).
  if (!field || field === 'suggestedTitle' || field === 'suggestedDescription' || !selected()) return;
  const input = event.target;
  edit(async (s) => {
    if (field === 'captionText') {
      setCaptionText(s, Number(input.dataset.cueIndex), input.value);
      return;
    }
    if (field === 'splitScreen') s.splitScreen = input.checked;
    else if (field === 'fitToFrame') { s.fitToFrame = input.checked; s.cropKeyframes = null; }
    else if (field === 'isMuted') s.isMuted = input.checked;
    else if (field === 'captionAnimated') s.captionAnimated = input.checked;
    else if (field === 'captionsHidden') s.captionsHidden = !input.checked;
    else s[field] = input.value;
    if (field === 'splitScreen' && input.checked && !s.splitCenters) {
      const source = await sourceFor(state.project.media.find((m) => m.id === s.mediaId));
      const media = state.project.media.find((m) => m.id === s.mediaId);
      s.splitCenters = await Framing.findSplitCenters(source, s.start, s.duration, { accessToken: accountToken(), usage: await usageFor(media, source) }).catch(() => null) ?? undefined;
    }
  });
});

document.addEventListener('input', (event) => {
  if (event.target.dataset?.field === 'suggestedTitle' || event.target.dataset?.field === 'suggestedDescription') {
    const s = selected();
    if (s) { s[event.target.dataset.field] = event.target.value; persist(); }
  }
});

async function regenerateCaptions() {
  if (state.task) return;
  const segment = selected();
  if (!segment) return;
  const project = state.project;
  const media = project.media.find((m) => m.id === segment.mediaId);
  const start = segment.start, duration = segment.duration;
  const task = beginTask('Relio AI · regenerating subtitles…');
  try {
    const source = await sourceFor(media);
    // The saved sentence transcript is in source seconds, as the engine expects.
    task.controller.signal.throwIfAborted();
    const saved = project.transcripts?.[media.id]?.cues ?? null;
    const { cues, words, notice } = await Selection.regenerateCaptions(source, { start, end: start + duration },
      { accessToken: accountToken(), usage: await usageFor(media, source) }, task.controller.signal, saved);
    task.controller.signal.throwIfAborted();
    if (state.task !== task || state.project !== project || !project.segments.includes(segment)) return;
    if (segment.start !== start || segment.duration !== duration) throw new Error('The Short was trimmed while captions were being made. Try regenerating captions again.');
    state.undo.push({ id: segment.id, before: JSON.stringify(segment) });
    if (state.undo.length > 50) state.undo.shift();
    segment.captions = cues.map((c) => ({ ...c, start: c.start - start }));
    segment.speechWords = words.map((w) => ({ ...w, start: w.start - start }));
    segment.captionNotice = notice ?? undefined;
    await store.saveProject(project, { isCurrent: () => state.project === project && state.task === task && !task.controller.signal.aborted });
    if (!task.controller.signal.aborted && state.project === project && state.selectedId === segment.id) selectShort(segment.id);
  } catch (error) {
    if (!task.controller.signal.aborted) reportGenerationError(error);
  } finally {
    endTask(task);
  }
}

window.addEventListener('beforeunload', (event) => {
  // Analysis and export run in this tab; leaving would lose them.
  if (state.task) { event.preventDefault(); event.returnValue = ''; }
});

document.addEventListener('mousedown', (event) => { if (event.target.id === 'dialog') closeDialog(); });

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#menu')) { closeMenu(); return; }
  if (event.key === 'Escape' && state.dialog) { closeDialog(); return; }
  if (state.dialog && event.key === 'Tab') { trapDialogFocus(event, $('#dialog')); return; }
  // Keys in the games panel belong to the game (Space drops a block there, it doesn't play the video).
  if (event.target.closest('input,textarea,select,.games-screen') || state.dialog) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); }
  if (event.key === ' ') { const play = $('[data-play]'); if (play) { event.preventDefault(); play.click(); } }
});

boot();
