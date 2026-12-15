// Offline check of project retention: node UI/api/_cleanup.test.js
const assert = require('node:assert/strict');
const { test } = require('node:test');
const cleanup = require('./cleanup');
const { plan, readProjects, cleanupExpired, loadKeepDays } = cleanup;
const page = (body, start = 0, total = body.length) => {
  const range = body.length ? `${start}-${start + body.length - 1}/${total}` : `*/${total}`;
  return { response: { ok: true, headers: new Headers({ 'Content-Range': range }) }, body };
};
const now = Date.parse('2026-11-20T00:00:00Z');
const day = (n) => new Date(now - n * 86_400_000).toISOString();
const video = (key) => ({ cloud: { uploaded: true, key } });
test('cleanup retains shared video and ignores unreadable dates', () => {
  const rows = [
    { id: 'old', user_id: 'u', updated: day(8), media: [video('a'), video('shared')] },
    { id: 'fresh', user_id: 'u', updated: day(2), media: [video('shared')] },
    { id: 'never-edited', user_id: 'u', created: day(10), media: [video('b')] },
    { id: 'no-date', user_id: 'u', media: [video('c')] },
    { id: 'other-user', user_id: 'v', updated: day(9), media: [video('shared')] },
  ];
  const result = plan(rows, now);
  assert.deepEqual(result.projects.map(({ user_id, id }) => `${user_id}/${id}`).sort(), ['u/never-edited', 'u/old', 'v/other-user']);
  // A video another project of the same account still uses stays; the same key under another account goes.
  assert.deepEqual(result.videos.sort(), ['u/a', 'u/b', 'v/shared']);
});
test('read every project page before choosing videos to delete', async () => {
  const first = Array.from({ length: 500 }, (_, i) => ({ id: String(i).padStart(4, '0'), user_id: 'u', updated: day(8), media: i === 0 ? [video('shared')] : [] }));
  const fresh = { id: '0500', user_id: 'u', updated: day(1), media: [video('shared')] };
  const queries = [];
  const inventory = await readProjects(async (query) => {
    queries.push(query);
    return queries.length === 1 ? page(first, 0, 501) : page([fresh], 500, 501);
  });
  assert.equal(inventory.length, 501);
  assert.match(queries[1], /order=user_id\.asc,id\.asc&limit=500&offset=500/);
  assert.ok(!plan(inventory, now).videos.includes('u/shared'), 'a video referenced on a later page must stay');
  const sameId = plan([{ id: 'same', user_id: 'u', updated: day(8), media: [video('a')] }, { id: 'same', user_id: 'v', updated: day(1), media: [video('a')] }], now);
  assert.deepEqual(sameId.projects, [{ user_id: 'u', id: 'same' }]);
  assert.deepEqual(sameId.videos, ['u/a']);
  await assert.rejects(readProjects(async () => ({ response: { ok: false }, body: [] })), /Could not read all projects/);
  await assert.rejects(readProjects(async () => page(first, 0, 1000)), /Could not read all projects/);
});

test('conditional deletes preserve newer edits and protect video still in use', async () => {

  const old = { id: 'old', user_id: 'u', updated: day(8), updated_at: day(8), media: [video('shared')] };
  const changed = { ...old, updated: day(1), updated_at: day(1) };
  let reads = 0;
  const deletedVideos = [];
  const retained = await cleanupExpired(now, async (query, init) => {
    if (init?.method === 'DELETE') {
      assert.match(query, /updated_at\.eq\./, 'delete must check the exact version read');
      return { response: { ok: true }, body: [] }; // The project was edited before deletion.
    }
    reads++;
    return page([old]);
  }, async (key) => deletedVideos.push(key));
  assert.deepEqual(retained, { projects: 0, videos: 0 });
  assert.deepEqual(deletedVideos, []);
  assert.equal(reads, 1);

  reads = 0;
  const after = await cleanupExpired(now, async (query, init) => {
    if (init?.method === 'DELETE') return { response: { ok: true }, body: [{ id: 'old' }] };
    reads++;
    return page(reads === 1 ? [old] : [{ ...changed, id: 'new' }]);
  }, async (key) => deletedVideos.push(key));
  assert.deepEqual(after, { projects: 1, videos: 0 }, 'a newly referenced video must be retained');
  assert.deepEqual(deletedVideos, []);

  reads = 0;
  const removed = await cleanupExpired(now, async (query, init) => {
    if (init?.method === 'DELETE') return { response: { ok: true }, body: [{ id: 'old' }] };
    return page(++reads === 1 ? [old] : []);
  }, async (key) => deletedVideos.push(key));
  assert.deepEqual(removed, { projects: 1, videos: 1 });
  assert.deepEqual(deletedVideos, ['u/shared']);
  deletedVideos.length = 0;

  await assert.rejects(cleanupExpired(now, async (query, init) => {
    if (init?.method === 'DELETE') return { response: { ok: true }, body: null };
    return page([old]);
  }, async (key) => deletedVideos.push(key)), /Could not delete projects/);
  assert.deepEqual(deletedVideos, [], 'unknown delete results must not trigger file deletion');
});

test('accounts use the longest active plan and an unreadable list stops cleanup', async () => {
  const ok = (body) => page(body.map((row, id) => ({ ...row, id: String(id) })));
  const read = async (q) => q.startsWith('subscriptions')
    ? ok([{ user_id: 'paid', price_id: 'p_creator' }, { user_id: 'big', price_id: 'p_tier1' }, { user_id: 'big', price_id: 'p_studio' }])
    : ok([{ price_id: 'p_creator', tier: 'creator' }, { price_id: 'p_tier1', tier: 'tier1' }, { price_id: 'p_studio', tier: 'studio' }]);
  const daysFor = await loadKeepDays(read);
  assert.equal(daysFor('nobody'), 1);
  assert.equal(daysFor('paid'), 5);
  assert.equal(daysFor('big'), 7, 'the longest plan wins');
  const DAY = 86_400_000, now = Date.now();
  const rows = [{ id: 'a', user_id: 'nobody', updated: new Date(now - 2 * DAY).toISOString(), media: [] },
    { id: 'b', user_id: 'paid', updated: new Date(now - 2 * DAY).toISOString(), media: [] }];
  assert.deepEqual(plan(rows, now, daysFor).projects.map((p) => p.id), ['a'], 'Free goes after 1 day, Creator keeps 5');
  await assert.rejects(loadKeepDays(async () => ({ response: { ok: false }, body: null })));
});

const studio = { id: 'sub-2', price_id: 'p_studio', user_id: 'second' };
const prices = [{ price_id: 'p_creator', tier: 'creator' }, { price_id: 'p_studio', tier: 'studio' }];
test('a page cap below the requested limit never shortens a paid subscription', async () => {
  const subs = [{ id: 'sub-1', price_id: 'p_creator', user_id: 'first' }, studio];
  const daysFor = await loadKeepDays(async (q, init) => {
    assert.equal(init.headers.Prefer, 'count=exact');
    const start = Number(q.match(/offset=(\d+)/)[1]);
    const rows = q.startsWith('subscriptions') ? subs : prices;
    return page(rows.slice(start, start + 1), start, rows.length);
  });
  assert.equal(daysFor('second'), 7);
  assert.deepEqual(plan([{ ...studio, updated: day(2) }], now, daysFor).projects, []);
});
test('unknown subscriptions, missing totals, partial and shifting pages fail safely', async () => {
  const days = await loadKeepDays(async q => q.startsWith('subscriptions') ? page([studio]) : page([]));
  assert.deepEqual(plan([{ ...studio, updated: day(30) }], now, days).projects, []);
  for (const second of [page([], 1, 2), page([studio], 1, 3), page([studio], 1, 2),
    { response: { ok: true, headers: new Headers() }, body: [] }]) {
    const read = async q => q.startsWith('plan_prices') ? page(prices)
      : q.includes('offset=0') ? page([studio], 0, 2) : second;
    await assert.rejects(loadKeepDays(read), /Could not read all subscriptions/);
  }
  let deleted = false;
  await assert.rejects(cleanupExpired(now, async (query, init) => {
    if (init?.method === 'DELETE') deleted = true;
    return page([{ ...studio, updated: day(12), updated_at: day(12) }], 0, 2);
  }), /Could not read all projects/);
  assert.equal(deleted, false);
});

test('incomplete billing reconciliation never reaches project cleanup', async (t) => {
  const billing = require('./_wayforpay');
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-only';
  t.after(() => {
    if (previous == null) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });
  const network = t.mock.method(global, 'fetch', async () => { throw Error('Unexpected request'); });
  const plans = t.mock.method(billing, 'syncPlans', async () => ({}));
  const orders = t.mock.method(billing, 'settleOpen', async () => ({}));
  for (const step of [plans, orders]) {
    for (const result of [null, { error: 1 }, { skipped: 2 }]) {
      step.mock.mockImplementationOnce(async () => {
        if (!result) throw new Error('Billing unavailable');
        return result;
      });
      const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
      await cleanup({ headers: { authorization: 'Bearer test-only' } }, res);
      assert.equal(res.statusCode, 502);
      assert.match(res.body.error, /Cleanup skipped/);
    }
  }
  assert.equal(network.mock.callCount(), 0);
});
