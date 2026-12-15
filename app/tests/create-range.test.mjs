// Check that the Create screen's default custom range is accepted by the real clip engine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { autoSettings, clipRange, quoteAnalysis, minuteLabel } from '../create.js';
import { regionInterval } from '../engine/models.js';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const defaultLine = app.match(/const defaultCustomEnd = [^\n]+/)[0];
const rangeFn = app.slice(app.indexOf('function rangeProblem('), app.indexOf('\nfunction renderCreate('));
const context = vm.createContext({});
vm.runInContext(`${defaultLine}\n${rangeFn}\nthis.defaultCustomEnd = defaultCustomEnd;`, context);

test('the default custom end stays inside videos of different lengths', () => {
  for (const seconds of [0.05, 1, 3.78, 63, 123.4, 3600.123]) {
    const end = context.defaultCustomEnd(seconds);
    assert.ok(end > 0 && end * 60 <= seconds);
    assert.equal(context.rangeProblem({ region: 'custom', media: { duration: seconds }, customStart: 0, customEnd: end }), null);
    assert.doesNotThrow(() => regionInterval('custom', seconds, 0, end * 60));
  }
});

test('invalid or incomplete custom ranges are rejected before generation', () => {
  for (const [start, end] of [[0, 1.01], [0, NaN], [1, 1], [-1, 0.5]]) {
    assert.ok(context.rangeProblem({ region: 'custom', media: { duration: 60 }, customStart: start, customEnd: end }));
  }
});

test('a short selection caps both the picker and Auto, even after changing a manual count', () => {
  const c = { ...autoSettings(), media: { duration: 3600 }, customStart: 5, customEnd: 10 };
  assert.equal(clipRange(c).target, 42);
  for (const region of ['firstHalf', 'lastHalf']) assert.equal(clipRange({ ...c, region }).max, 21);
  assert.deepEqual(clipRange({ ...c, region: 'custom', count: 40 }), { start: 300, end: 600, max: 4, count: 4, target: 4 });
  assert.equal(clipRange({ ...c, region: 'custom' }).target, 4);
  assert.equal(clipRange({ ...c, region: 'custom', customEnd: 6.5 }).target, 1);
  assert.throws(() => clipRange({ ...c, region: 'custom', customEnd: NaN }));
});

function quote({ tier = 'free', used = 0, allowance = 20, runs = 0, charge = 0, reserved = false, missing = false } = {}, seconds = 3600) {
  const db = {
    from(table) {
      assert.equal(table, 'usage_videos');
      return { select() { return this; }, eq(k, v) { assert.equal(v, k === 'video' ? 'key' : 'user'); return this; },
        limit: async () => ({ data: reserved ? [{ video: 'key' }] : [] }) };
    },
    rpc: async (name) => name === 'my_analysis_quote' ? { error: { code: 'PGRST202' } }
      : { data: [{ my_plan: { tier }, my_usage: { used, allowance }, my_reanalysis: { runs, charge } }[name]], error: missing },
  };
  return quoteAnalysis(db, 'user', 'key', seconds);
}

test('one quote reads the server charge and remaining balance together and fails closed on malformed or failed reads', async () => {
  const price = { runs: 1, cost: 10, remaining: 0, capped: false };
  const request = (response) => quoteAnalysis({ rpc: async (name, args) => {
    assert.equal(name, 'my_analysis_quote');
    assert.deepEqual(args, { p_video: 'key', p_minutes: 60 });
    return response;
  } }, 'user', 'key', 3600);
  assert.deepEqual(await request({ data: [price] }), { key: 'key', runs: 1, cost: 10, left: 0, capped: false });
  for (const result of [{ error: { code: '503' } }, { data: [] }, { data: [{ ...price, cost: null }] },
    { data: [{ ...price, remaining: NaN }] }, { data: [{ ...price, runs: -1 }] }]) await assert.rejects(request(result), /Usage unavailable/);
});

test('before rollout show the current allowance and full-source cost, the Free cap, and actual repeat charges', async () => {
  const paid = await quote({ tier: 'creator', allowance: 450, used: 400 });
  assert.equal(paid.cost, 60);
  assert.equal(paid.left, 50);
  assert.equal((await quote({ tier: 'free', used: 5 })).left, 15);
  assert.equal((await quote({})).cost, 20);
  assert.equal((await quote({}, 600)).cost, 10);
  assert.equal((await quote({ reserved: true, runs: 1, charge: 10 })).cost, 10);
  assert.equal((await quote({ reserved: true, used: 20 })).cost, 0);
  assert.equal(minuteLabel(3.5), '3 min 30 s');
  assert.equal(minuteLabel(20, true), '20 хв');
  await assert.rejects(quote({ missing: true }));
});

test('one click starts Auto with the defaults and custom settings still work', async () => {
  const calls = [];
  const c = { ...autoSettings(), media: { duration: 600 }, customEnd: 10, step: 2, quote: { cost: 10, left: 20 }, project: {} };
  const ctx = vm.createContext({ state: { create: c }, autoSettings, makeShorts: (...args) => calls.push(args), renderCreate() {} });
  vm.runInContext(defaultLine + '\n' + rangeFn + app.slice(app.indexOf('async function createAction('), app.indexOf('// MARK: Settings')), ctx);
  await ctx.createAction('auto');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].captionStyle, 'auto');
  assert.equal(calls[0][1].videoType, 'auto');
  assert.equal(calls[0][1].count, 0);
  await ctx.createAction('custom');
  assert.equal(c.custom, true);
  c.count = 3;
  c.style = 'minimal';
  await ctx.createAction('next');
  await ctx.createAction('next');
  await ctx.createAction('make');
  assert.equal(calls[1][1].count, 3);
  assert.equal(calls[1][1].captionStyle, 'minimal');
  c.quote.left = 0;
  await ctx.createAction('make');
  assert.equal(calls.length, 2);
});
