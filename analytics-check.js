// Offline browser analytics and handoff contract checks. Run with node --test UI/analytics-check.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = (file) => fs.readFileSync(__dirname + '/' + file, 'utf8');

function page(url = 'https://relioclips.com/') {
  const local = new Map(), writes = [], claims = new Set(), events = [];
  const window = {
    va(type, event) { if (type === 'event') events.push(event.name); else if (type === 'beforeSend') this.before = event; },
    prismDb: {
      auth: { onAuthStateChange(fn) { window.authChanged = fn; } },
      from: (table) => ({ async insert(row) { assert.equal(table, 'analytics_events'); writes.push(row); } }),
      async rpc(fn, params) {
        assert.equal(fn, 'record_first_milestone');
        const exists = claims.has(params.p_name);
        claims.add(params.p_name);
        return { data: !exists };
      },
    },
  };
  vm.runInNewContext(read('analytics.js'), { window, location: new URL(url),
    localStorage: { getItem: (k) => local.get(k), setItem: (k, v) => local.set(k, v), removeItem: (k) => local.delete(k) } });
  return { window, writes, claims, events };
}

test('demo interaction is separate from autoplay and sample exports never claim account milestones', async () => {
  const { window, writes, claims, events } = page();
  window.prismTrack('demo_started');
  window.prismTrack('demo_finished');
  window.prismDemoEngaged();
  window.prismDemoEngaged();
  window.prismTrack('sample_exported', { sample: 'gameplay' });
  assert.equal(claims.size, 0);
  assert.deepEqual(writes.map((w) => w.name), ['demo_started', 'demo_finished', 'demo_engaged', 'sample_exported']);
  for (const action of ['live_started', 'analysis_started', 'clip_exported', 'live_downloaded']) window.prismTrack(action);
  await Promise.resolve();
  assert.deepEqual(events.filter((name) => name.startsWith('first_')), ['first_analysis_started', 'first_export']);
  assert.ok(writes.every((w) => !w.name.startsWith('first_')));
});

test('batch exports reuse the first claim, retry a failed write and reset on an account change', async () => {
  const { window, writes, events } = page('https://relioclips.com/app/create');
  let requests = 0;
  window.prismDb.rpc = async () => ++requests === 1 ? { error: true } : { data: true };
  window.authChanged('SIGNED_IN', { user: { id: 'a' } });
  window.prismTrack('clip_exported', { quality: 'uhd' });
  await Promise.resolve();
  for (let i = 0; i < 10; i++) window.prismTrack('clip_exported', { quality: 'uhd' });
  await Promise.resolve();
  window.authChanged('TOKEN_REFRESHED', { user: { id: 'a' } });
  window.prismTrack('live_downloaded');
  assert.equal(requests, 2);
  window.authChanged('SIGNED_IN', { user: { id: 'b' } });
  window.prismTrack('live_downloaded');
  await Promise.resolve();
  assert.equal(requests, 3);
  assert.equal(events.filter(name => name === 'first_export').length, 2);
  assert.equal(writes.filter(row => row.data.quality === 'uhd').length, 11);
});

test('URL properties drop names, addresses and auth tokens, and opt-outs skip RPCs too', () => {
  const { window } = page();
  assert.equal(window.before({ url: 'https://relioclips.com/app/folder/user-slug?email=private#token' }).url, 'https://relioclips.com/app/folder/[folder]');
  assert.equal(window.before({ url: '/app/project/title-example/short-23' }).url, '/app/project/[project]/short/[n]');
  assert.equal(window.before({ url: '/app/live/kick/private' }).url, '/app/live/[channel]');
  for (const url of ['https://relioclips.com/?notrack', 'http://localhost:4173/', 'https://preview.example.org/']) {
    const { window: other, writes, events, claims } = page(url);
    other.prismTrack('analysis_started');
    other.prismDemoEngaged();
    assert.equal(writes.length + events.length + claims.size, 0);
    assert.equal(other.before({ url }), null);
  }
});

test('both account states use the same two redirects and signed delivery subjects', () => {
  for (const template of ['confirm-signup', 'magic-link']) {
    const prefix = '../supabase/email-templates/' + template;
    const body = read(prefix + '.html'), subject = read(prefix + '.subject.txt').trim();
    assert.match(body, /{{ .ConfirmationURL }}/);
    for (const [path, title] of [['/app/create', 'Open Relio for videos'], ['/app/live/new', 'Open Relio for live streams']]) {
      const url = 'https://relioclips.com' + path + '?from=phone';
      assert.ok(body.split('<!doctype')[0].includes(url));
      assert.ok(subject.includes('eq .RedirectTo "' + url + '" }}' + title + '{{'));
      assert.ok(read('api/resend.js').includes("'" + title + "'"));
      assert.ok(read('AUTH-SETUP.md').includes(url));
    }
  }
});

test('only signed-in desktop arrivals count once, including a legacy phone link', () => {
  const app = read('app/app.js');
  const code = app.slice(app.indexOf('const handoffPath ='), app.indexOf('const lengthBucket ='));
  for (const [path, phone, expected] of [
    ['/app/live/new?from=phone', false, 'live'], ['/app/create?from=phone', false, 'video'],
    ['/app/?from=phone', false, 'video'], ['/app?from=phone', false, 'video'],
    ['/app/create?from=phone', true, null], ['/app/live/new', false, null],
    ['/app/project/private?from=phone', false, null],
  ]) {
    const location = new URL('https://relioclips.com' + path);
    const events = [], state = { session: null };
    const context = vm.createContext({ location, URL, URLSearchParams, state,
      matchMedia: () => ({ matches: phone }), track: (name, data) => events.push([name, data.workflow]),
      history: { replaceState: (s, title, url) => { location.href = new URL(url, location).href; } },
    });
    vm.runInContext(code, context);
    context.recordHandoff();
    assert.equal(events.length, 0);
    state.session = { user: { id: 'one' } };
    context.recordHandoff();
    context.recordHandoff();
    assert.deepEqual(events, expected ? [['handoff_arrived', expected]] : []);
    if (expected || phone) assert.equal(location.searchParams.has('from'), false);
    if (expected === 'video') assert.equal(location.pathname, '/app/create');
  }
});
