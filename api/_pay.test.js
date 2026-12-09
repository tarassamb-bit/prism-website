// Offline tests of the WayForPay endpoint (api/pay.js): node --test UI/api/_pay.test.js
// Every outside call is faked below; an unexpected URL fails the test.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

Object.assign(process.env, {
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', WAYFORPAY_MERCHANT_ACCOUNT: 'test_merch', WAYFORPAY_SECRET_KEY: 'secret', WAYFORPAY_MERCHANT_PASSWORD: 'pw',
});
const handler = require('./pay');

const SB = 'https://isdplhahgggundbohmlr.supabase.co';
const USER = '11111111-2222-4333-8444-555555555555';
const md5 = (parts) => crypto.createHmac('md5', 'secret').update(parts.join(';')).digest('hex');
const ref = (kind) => `relio-${kind}-${crypto.randomUUID()}`;

// Fake network state, reset before every test.
let s;
beforeEach(() => {
  s = {
    calls: [], unexpected: [],
    user: { id: USER, email: 'buyer@example.com' }, // null: signed out
    plan: null, // what rpc/prism_plan answers
    subs: [], // the user's WayForPay subscription rows
    orders: [], // wfp_orders rows
    check: {}, // WayForPay CHECK_STATUS answer
    regular: () => ({ reasonCode: 4100, reason: 'Ok' }), // WayForPay regularApi answer
    fail: () => false, // (url, method) => true makes Supabase answer 500
  };
});
afterEach(() => assert.deepEqual(s.unexpected, [], 'no call outside the faked services'));

global.fetch = async (url, init = {}) => {
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  s.calls.push({ url, method, body, headers: init.headers });
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const empty = (status) => new Response(null, { status });
  if (url.startsWith(SB) && s.fail(url, method)) return json({ message: 'boom' }, 500);
  if (url === `${SB}/auth/v1/user` && method === 'GET') return s.user ? json(s.user) : json({ msg: 'invalid JWT' }, 401);
  if (url === 'https://api.wayforpay.com/api' && method === 'POST') return json(s.check);
  if (url === 'https://api.wayforpay.com/regularApi' && method === 'POST') return json(s.regular(body));
  const rest = url.startsWith(`${SB}/rest/v1/`) ? url.slice(`${SB}/rest/v1/`.length) : '';
  if (rest === 'rpc/prism_plan' && method === 'POST') return json(s.plan);
  if (rest.startsWith('subscriptions?user_id=eq.') && method === 'GET') return json(s.subs);
  if (rest === 'wfp_orders' && method === 'POST') return empty(201);
  if (rest.startsWith('wfp_orders?user_id=eq.') && rest.includes('status=eq.paid') && method === 'GET') return json(s.paidOrders ?? []);
  if (rest.startsWith('wfp_orders?user_id=eq.') && method === 'GET') return json(s.openOrders ?? []); // unfinished orders, for the hourly limit
  if (rest.startsWith('wfp_orders?order_ref=eq.')) {
    const wanted = decodeURIComponent(/order_ref=eq\.([^&]+)/.exec(rest)[1]);
    const rows = s.orders.filter((o) => o.order_ref === wanted && (!rest.includes('status=eq.created') || o.status === 'created')
      && (!rest.includes('user_id=eq.') || rest.includes(`user_id=eq.${o.user_id}`))
      && (!rest.includes('status=neq.paid') || o.status !== 'paid'));
    if (method === 'GET') return json(rows);
    if (method === 'PATCH') { rows.forEach((o) => Object.assign(o, body)); return json(rows); }
  }
  if (rest === 'subscriptions?on_conflict=id' && method === 'POST') return empty(201);
  if (rest.startsWith('subscriptions?id=eq.') && method === 'PATCH') return empty(204);
  if (/^(minute|live)_packs\?on_conflict=transaction_id$/.test(rest) && method === 'POST') return empty(201);
  if (/^(minute|live)_packs\?transaction_id=eq\./.test(rest) && method === 'DELETE') return empty(204);
  s.unexpected.push(`${method} ${url}`);
  throw new Error(`Unexpected fetch: ${method} ${url}`);
};

// Drives the real handler. `body`: what Vercel puts in req.body; `chunks`: the raw request stream.
async function hit({ method = 'POST', action, query = '', headers = {}, body, chunks = [] }) {
  const req = {
    method, url: `/api/pay?action=${action}${query}`, headers: { host: 'relioclips.com', authorization: 'Bearer token', ...headers }, body,
    async *[Symbol.asyncIterator]() { yield* chunks; },
  };
  const res = { statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end(data) { this.ended = true; this.data = data; } };
  await handler(req, res);
  assert.ok(res.ended, 'the response is ended');
  return { status: res.statusCode, headers: res.headers, json: () => JSON.parse(res.data) };
}
const callsTo = (part, method) => s.calls.filter((c) => c.url.includes(part) && (!method || c.method === method));
const orderInserts = () => callsTo('/rest/v1/wfp_orders', 'POST');
const wfpCalls = () => callsTo('api.wayforpay.com');
const checkout = (input, headers) => hit({ action: 'checkout', body: JSON.stringify(input), headers });

describe('checkout', () => {
  it('answers 401 to a signed-out buyer and saves no order', async () => {
    s.user = null;
    const res = await checkout({ kind: 'minutes' });
    assert.equal(res.status, 401);
    assert.equal(orderInserts().length, 0);
  });

  it('answers 400 to an unknown kind or tier', async () => {
    for (const input of [{ kind: 'gold' }, {}, { kind: 'plan', tier: 'platinum' }, { kind: 'plan' }]) {
      assert.equal((await checkout(input)).status, 400, JSON.stringify(input));
    }
    assert.equal(orderInserts().length, 0);
  });

  // Was a bug (fixed): pay.js:47/57 look up PLANS[tier] and PACKS[kind] on plain objects, so inherited keys ('constructor', '__proto__', 'toString') pass and a junk order (amount NaN) is saved and offered for payment.
  it('answers 400 to a tier or kind that is only an inherited object key', async () => {
    for (const input of [{ kind: 'plan', tier: 'constructor' }, { kind: 'plan', tier: '__proto__' }, { kind: 'toString' }]) {
      assert.equal((await checkout(input)).status, 400, JSON.stringify(input));
    }
    assert.equal(orderInserts().length, 0);
  });

  it('answers 400 to a body that is not JSON', async () => {
    assert.equal((await hit({ action: 'checkout', body: '{nope' })).status, 400);
  });

  // Was a bug (fixed): pay.js:43 reads input.kind without checking input is an object, so a JSON `null` body crashes with a TypeError (500).
  it('answers 400 to a JSON body that is null', async () => {
    assert.equal((await hit({ action: 'checkout', body: 'null' })).status, 400);
  });

  it('answers 409 to the same or a lower plan and saves no order', async () => {
    s.plan = 'creator';
    s.subs = [{ id: ref('plan'), next_billed_at: '2026-12-30T00:00:00.000Z', scheduled_change: null }];
    const same = await checkout({ kind: 'plan', tier: 'creator' });
    const lower = await checkout({ kind: 'plan', tier: 'tier1' });
    assert.equal(same.status, 409);
    assert.equal(lower.status, 409);
    assert.equal(orderInserts().length, 0);
  });

  it('saves an upgrade from tier1 to studio as replacing the current WayForPay plan, at 99', async () => {
    const old = ref('plan');
    s.plan = 'tier1';
    s.subs = [{ id: old, next_billed_at: '2026-12-30T00:00:00.000Z', scheduled_change: null }];
    const res = await checkout({ kind: 'plan', tier: 'studio' });
    assert.equal(res.status, 200);
    const [insert] = orderInserts();
    assert.equal(insert.body.replaces, old);
    assert.equal(insert.body.amount, 99);
    assert.equal(insert.body.tier, 'studio');
    assert.equal(insert.body.user_id, USER);
    assert.equal(res.json().fields.amount, 99);
    assert.equal(res.json().fields.regularAmount, 99);
  });

  it('charges 30 today but 25 a month for Creator with the minutes pack', async () => {
    const res = await checkout({ kind: 'plan', tier: 'creator', withPack: true });
    assert.equal(res.status, 200);
    const { fields } = res.json();
    assert.equal(fields.amount, 30);
    assert.equal(fields.regularAmount, 25);
    assert.equal(fields.regularMode, 'monthly');
    assert.deepEqual(fields['productPrice[]'], [25, 5]);
    const [insert] = orderInserts();
    assert.equal(insert.body.amount, 30);
    assert.equal(insert.body.with_pack, true);
    assert.equal(insert.body.replaces, null);
  });

  for (const [kind, price] of [['minutes', 5], ['live', 3]]) {
    it(`charges ${price} once for the ${kind} pack, without monthly fields`, async () => {
      const res = await checkout({ kind });
      assert.equal(res.status, 200);
      const { url, fields } = res.json();
      assert.equal(url, 'https://secure.wayforpay.com/pay');
      assert.equal(fields.amount, price);
      for (const field of ['regularMode', 'regularAmount', 'regularOn', 'regularBehavior', 'dateNext', 'dateEnd']) assert.ok(!(field in fields), field);
      const [insert] = orderInserts();
      assert.deepEqual({ kind: insert.body.kind, amount: insert.body.amount, tier: insert.body.tier, replaces: insert.body.replaces }, { kind, amount: price, tier: null, replaces: null });
      assert.equal(callsTo('rpc/prism_plan').length, 0, 'a pack does not depend on the plan');
    });
  }

  it('signs the payment fields with the merchant secret, for the order it saved', async () => {
    const res = await checkout({ kind: 'plan', tier: 'creator', withPack: true });
    const { fields } = res.json();
    assert.match(fields.orderReference, /^relio-plan-[0-9a-f-]{36}$/);
    assert.equal(orderInserts()[0].body.order_ref, fields.orderReference);
    assert.equal(fields.merchantAccount, 'test_merch');
    assert.equal(fields.merchantSignature, md5(['test_merch', 'relioclips.com', fields.orderReference, fields.orderDate, fields.amount, 'EUR',
      ...fields['productName[]'], ...fields['productCount[]'], ...fields['productPrice[]']]));
  });

  it('returns the buyer to localhost when the request came from localhost, and to the live site otherwise', async () => {
    const local = (await checkout({ kind: 'minutes' }, { host: 'localhost:4173' })).json().fields;
    const live = (await checkout({ kind: 'minutes' })).json().fields;
    const other = (await checkout({ kind: 'minutes' }, { host: 'evil.example' })).json().fields;
    assert.equal(local.returnUrl, 'http://localhost:4173/api/pay?action=return');
    assert.equal(live.returnUrl, 'https://relioclips.com/api/pay?action=return');
    assert.equal(other.returnUrl, 'https://relioclips.com/api/pay?action=return');
    for (const fields of [local, live, other]) assert.equal(fields.serviceUrl, 'https://relioclips.com/api/pay?action=notify');
  });

  it('reads the body from the request stream and from a body Vercel already parsed', async () => {
    const streamed = await hit({ action: 'checkout', chunks: ['{"kind":', '"live"}'] });
    const parsed = await hit({ action: 'checkout', body: { kind: 'live' } });
    assert.equal(streamed.status, 200);
    assert.equal(parsed.status, 200);
  });

  it('answers 502 without payment fields when the order cannot be saved', async () => {
    s.fail = (url, method) => url.endsWith('/rest/v1/wfp_orders') && method === 'POST';
    const res = await checkout({ kind: 'minutes' });
    assert.equal(res.status, 502);
    assert.equal(res.json().fields, undefined);
  });
});

describe('checkout safety', () => {
  const REF = 'relio-plan-0f3c9a52-6b1e-4c1d-9e3a-2b7c8d9e0f1a';
  it('starts a new plan payment while an earlier one is still unconfirmed (buyer went back from the payment page)', async () => {
    s.openOrders = [{ order_ref: REF }];
    s.orders = [{ order_ref: REF, user_id: USER, kind: 'plan', tier: 'creator', with_pack: false, amount: 25, currency: 'EUR', status: 'created' }];
    s.check = {}; // WayForPay gave no status
    const res = await checkout({ kind: 'plan', tier: 'creator' });
    assert.equal(res.status, 200);
    assert.equal(orderInserts().length, 1);
  });
  it('lets a customer who cancelled resubscribe to the same plan before it ends', async () => {
    s.plan = 'creator';
    s.subs = [{ id: 'relio-plan-old', status: 'active', price_id: 'wfp_creator', next_billed_at: new Date().toISOString(), scheduled_change: { action: 'cancel', effective_at: new Date().toISOString() } }];
    const res = await checkout({ kind: 'plan', tier: 'creator' });
    assert.equal(res.status, 200);
    assert.equal(orderInserts().length, 1);
  });
  it('lets a customer whose card was declined pay the same plan again', async () => {
    s.plan = 'creator';
    s.subs = [{ id: 'relio-plan-old', status: 'past_due', price_id: 'wfp_creator', next_billed_at: new Date().toISOString(), scheduled_change: null }];
    const res = await checkout({ kind: 'plan', tier: 'creator' });
    assert.equal(res.status, 200);
    assert.equal(orderInserts()[0].body.replaces, 'relio-plan-old');
  });
});

describe('checkout limits', () => {
  it('refuses a sixth unfinished payment within an hour', async () => {
    s.openOrders = Array.from({ length: 5 }, (_, i) => ({ order_ref: `relio-live-${i}` }));
    const res = await checkout({ kind: 'live' });
    assert.equal(res.status, 429);
    assert.equal(orderInserts().length, 0);
  });
});

describe('notify', () => {
  const REF = 'relio-plan-0f3c9a52-6b1e-4c1d-9e3a-2b7c8d9e0f1a';
  function signedNotice(over = {}) {
    const n = { merchantAccount: 'test_merch', orderReference: REF, amount: 30, currency: 'EUR', authCode: '541963', cardPan: '41****8217', transactionStatus: 'Approved', reasonCode: 1100, ...over };
    n.merchantSignature = md5([n.merchantAccount, n.orderReference, n.amount, n.currency, n.authCode, n.cardPan, n.transactionStatus, n.reasonCode]);
    return n;
  }
  const paidOrder = () => {
    s.orders = [{ order_ref: REF, user_id: USER, kind: 'plan', tier: 'creator', with_pack: true, amount: 30, currency: 'EUR', replaces: null, status: 'created' }];
    s.check = { transactionStatus: 'Approved', amount: 30, currency: 'EUR' };
  };
  function assertAccepted(res) {
    assert.equal(res.status, 200);
    const answer = res.json();
    assert.deepEqual(Object.keys(answer).sort(), ['orderReference', 'signature', 'status', 'time']);
    assert.equal(answer.orderReference, REF);
    assert.equal(answer.status, 'accept');
    assert.ok(Math.abs(answer.time - Date.now() / 1000) < 60, 'time is now, in Unix seconds');
    assert.equal(answer.signature, md5([REF, 'accept', answer.time]));
  }
  it('takes the plan and pack back on a signed refund notice that WayForPay confirms', async () => {
    paidOrder();
    s.orders[0].status = 'paid';
    s.check = { transactionStatus: 'Refunded', amount: 30, currency: 'EUR' };
    assertAccepted(await hit({ action: 'notify', body: JSON.stringify(signedNotice({ transactionStatus: 'Refunded' })) }));
    assert.ok(callsTo('api.wayforpay.com/regularApi').some((c) => c.body.requestType === 'REMOVE' && c.body.orderReference === REF));
    assert.ok(callsTo(`subscriptions?id=eq.${REF}`, 'PATCH').some((c) => c.body.status === 'canceled'));
    assert.equal(callsTo(`minute_packs?transaction_id=eq.${REF}`, 'DELETE').length, 1);
  });

  it('settles a notice whose JSON has & and = in it, sent as a form body that Vercel split apart', async () => {
    paidOrder();
    const raw = JSON.stringify({ ...signedNotice(), repayUrl: 'https://secure.wayforpay.com/repay?a=1&b=2' });
    const parsedByVercel = require('node:querystring').parse(raw);
    assert.ok(Object.keys(parsedByVercel).length > 1, 'Vercel really splits it');
    assertAccepted(await hit({ action: 'notify', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: parsedByVercel }));
    assertSettled();
  });

  it('answers no accept while a refund is still in progress, so WayForPay reports it again', async () => {
    paidOrder();
    const res = await hit({ action: 'notify', body: JSON.stringify(signedNotice({ transactionStatus: 'RefundInProcessing' })) });
    assert.notEqual(res.status, 200);
  });
  it('stops the monthly charge of a paid plan whose order no longer exists (account deleted meanwhile)', async () => {
    s.orders = [];
    assertAccepted(await hit({ action: 'notify', body: JSON.stringify(signedNotice()) }));
    assert.ok(callsTo('api.wayforpay.com/regularApi').some((c) => c.body.requestType === 'REMOVE' && c.body.orderReference === REF));
  });

  function assertSettled() {
    assert.equal(s.orders[0].status, 'paid');
    const [sub] = callsTo('subscriptions?on_conflict=id', 'POST');
    assert.equal(sub.body.id, REF);
    assert.equal(sub.body.price_id, 'wfp_creator');
    assert.equal(callsTo('minute_packs', 'POST').length, 1);
  }

  it('answers 400 to an unsigned or forged notice and settles nothing', async () => {
    paidOrder();
    const { merchantSignature, ...unsigned } = signedNotice();
    const forgedKey = { ...unsigned, merchantSignature: crypto.createHmac('md5', 'wrong').update('x').digest('hex') };
    const changedAmount = { ...signedNotice(), amount: 3000 };
    for (const notice of [unsigned, forgedKey, changedAmount, {}]) {
      assert.equal((await hit({ action: 'notify', body: JSON.stringify(notice) })).status, 400);
    }
    assert.equal((await hit({ action: 'notify', body: 'not json at all' })).status, 400);
    assert.equal(callsTo('wfp_orders').length, 0);
    assert.equal(wfpCalls().length, 0);
    assert.equal(s.orders[0].status, 'created');
  });

  it('settles a signed JSON notice and answers with a signed accept', async () => {
    paidOrder();
    const res = await hit({ action: 'notify', body: JSON.stringify(signedNotice()) });
    assertAccepted(res);
    assertSettled();
  });

  it('settles a signed notice sent as the single key of a form body (raw stream)', async () => {
    paidOrder();
    const form = new URLSearchParams({ [JSON.stringify(signedNotice())]: '' }).toString();
    const res = await hit({ action: 'notify', chunks: [form.slice(0, 40), form.slice(40)] });
    assertAccepted(res);
    assertSettled();
  });

  // Was a bug (fixed): pay.js:15 re-stringifies a body Vercel already parsed; a form body {"<json>": ""} then has no orderReference, so every notification of this shape is refused (400).
  it('settles a signed notice sent as the single key of a form body that Vercel already parsed', async () => {
    paidOrder();
    const res = await hit({ action: 'notify', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: { [JSON.stringify(signedNotice())]: '' } });
    assertAccepted(res);
    assertSettled();
  });

  it('answers non-200 when Supabase fails while settling, so WayForPay retries', async () => {
    paidOrder();
    s.fail = (url) => url.includes('/rest/v1/wfp_orders');
    const readFails = await hit({ action: 'notify', body: JSON.stringify(signedNotice()) });
    assert.notEqual(readFails.status, 200);
    s.fail = (url) => url.includes('subscriptions?on_conflict=id');
    const saveFails = await hit({ action: 'notify', body: JSON.stringify(signedNotice()) });
    assert.notEqual(saveFails.status, 200);
  });

  // Was a bug (fixed): _wayforpay.js:135-145 marks the order paid before saving the subscription; when that save fails, WayForPay's retry finds 'already paid' and the paid plan is never applied.
  it('applies the plan on WayForPay\'s retry after a failed save', async () => {
    paidOrder();
    s.fail = (url) => url.includes('subscriptions?on_conflict=id');
    assert.notEqual((await hit({ action: 'notify', body: JSON.stringify(signedNotice()) })).status, 200);
    s.fail = () => false;
    s.calls = [];
    assertAccepted(await hit({ action: 'notify', body: JSON.stringify(signedNotice()) }));
    assert.equal(callsTo('subscriptions?on_conflict=id', 'POST').length, 1, 'the retry saves the subscription');
  });
});

describe('return', () => {
  // The order number rides along on known orders (checked in its own test); the rest of the address is compared here.
  const back = async (query, method = 'GET', body) => {
    const res = await hit({ method, action: 'return', query, body, headers: { authorization: undefined } });
    if (res.headers.location) res.headers.location = res.headers.location.replace(/&order=relio-[a-z]+-[0-9a-f-]{36}$/, '');
    return res;
  };
  const order = (orderRef, kind, amount) => {
    s.orders = [{ order_ref: orderRef, user_id: USER, kind, tier: kind === 'plan' ? 'tier1' : null, with_pack: false, amount, currency: 'EUR', replaces: null, status: 'created' }];
  };

  it('opens the plans page with payment=done after a paid plan (GET)', async () => {
    const orderRef = ref('plan');
    order(orderRef, 'plan', 9);
    s.check = { transactionStatus: 'Approved', amount: 9, currency: 'EUR' };
    const res = await back(`&orderReference=${orderRef}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/app/settings/plan?payment=done');
    const [check] = callsTo('api.wayforpay.com/api');
    assert.deepEqual(check.body, { transactionType: 'CHECK_STATUS', merchantAccount: 'test_merch', orderReference: orderRef, merchantSignature: md5(['test_merch', orderRef]), apiVersion: 1 });
  });

  it('opens the usage page with payment=done after a paid pack (form POST)', async () => {
    for (const [kind, amount] of [['minutes', 5], ['live', 3]]) {
      const orderRef = ref(kind);
      order(orderRef, kind, amount);
      s.check = { transactionStatus: 'Approved', amount, currency: 'EUR' };
      const res = await back('', 'POST', new URLSearchParams({ orderReference: orderRef, transactionStatus: 'Approved' }).toString());
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, '/app/settings/usage?payment=done');
    }
  });

  it('reads the order from a form POST that Vercel already parsed', async () => {
    const orderRef = ref('minutes');
    order(orderRef, 'minutes', 5);
    s.check = { transactionStatus: 'Approved', amount: 5, currency: 'EUR' };
    const res = await back('', 'POST', { orderReference: orderRef });
    assert.equal(res.headers.location, '/app/settings/usage?payment=done');
  });

  it('never asks WayForPay about a malformed order reference and answers payment=pending', async () => {
    for (const [orderRef, where] of [['relio-plan-nope', 'plan'], ['relio-plan-../../etc', 'plan'], ['evil', 'usage'], ['', 'usage']]) {
      const res = await back(`&orderReference=${encodeURIComponent(orderRef)}`);
      assert.equal(res.status, 303);
      assert.equal(res.headers.location, `/app/settings/${where}?payment=pending`, orderRef);
    }
    assert.equal(wfpCalls().length, 0);
    assert.equal(callsTo('/rest/v1/').length, 0);
  });

  it('answers payment=failed when WayForPay declined or expired the payment', async () => {
    for (const status of ['Declined', 'Expired']) {
      const orderRef = ref('plan');
      order(orderRef, 'plan', 9);
      s.check = { transactionStatus: status };
      const res = await back(`&orderReference=${orderRef}`);
      assert.equal(res.headers.location, '/app/settings/plan?payment=failed');
      assert.equal(s.orders[0].status, 'declined');
    }
    assert.equal(callsTo('subscriptions').length, 0);
  });

  it('answers payment=pending while WayForPay is still processing or when settling fails', async () => {
    const orderRef = ref('plan');
    order(orderRef, 'plan', 9);
    s.check = { transactionStatus: 'InProcessing' };
    assert.equal((await back(`&orderReference=${orderRef}`)).headers.location, '/app/settings/plan?payment=pending');
    s.fail = () => true;
    const res = await back(`&orderReference=${orderRef}`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, '/app/settings/plan?payment=pending');
  });
});

describe('status', () => {
  const REF = 'relio-live-0f3c9a52-6b1e-4c1d-9e3a-2b7c8d9e0f1a';
  const status = (order, headers) => hit({ action: 'status', query: `&order=${encodeURIComponent(order)}`, headers });
  it('settles the buyer\'s own order and says how it went', async () => {
    s.orders = [{ order_ref: REF, user_id: USER, kind: 'live', tier: null, with_pack: false, amount: 3, currency: 'EUR', status: 'created' }];
    s.check = { transactionStatus: 'Approved', amount: 3, currency: 'EUR' };
    const res = await status(REF);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json(), { payment: 'done' });
    assert.equal(s.orders[0].status, 'paid');
  });
  it('answers 404 for someone else\'s order and 400 for a malformed one, without asking WayForPay', async () => {
    s.orders = [];
    assert.equal((await status(REF)).status, 404);
    assert.equal((await status('relio-live-x')).status, 400);
    assert.equal(wfpCalls().length, 0);
  });
  it('the return from WayForPay passes the order on to the app', async () => {
    s.orders = [{ order_ref: REF, user_id: USER, kind: 'live', tier: null, with_pack: false, amount: 3, currency: 'EUR', status: 'created' }];
    s.check = { transactionStatus: 'InProcessing' };
    const res = await hit({ method: 'GET', action: 'return', query: `&orderReference=${REF}`, headers: { authorization: undefined } });
    assert.equal(res.headers.location, `/app/settings/usage?payment=pending&order=${REF}`);
  });
  it('needs a signed-in buyer', async () => {
    s.user = null;
    assert.equal((await status(REF)).status, 401);
  });
});

describe('history', () => {
  it('lists the buyer\'s paid purchases with plain names and euro amounts', async () => {
    s.paidOrders = [
      { kind: 'plan', tier: 'creator', with_pack: true, amount: '30', currency: 'EUR', created: '2026-11-30T10:00:00Z' },
      { kind: 'live', tier: null, with_pack: false, amount: '3', currency: 'EUR', created: '2026-11-29T10:00:00Z' },
    ];
    const res = await hit({ action: 'history' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json().purchases, [
      { at: '2026-11-30T10:00:00Z', what: 'Relio Clips Creator (monthly) + 100 extra video minutes', amount: 30, currency: 'EUR' },
      { at: '2026-11-29T10:00:00Z', what: 'Relio Clips: 10 extra Live hours', amount: 3, currency: 'EUR' },
    ]);
    assert.ok(callsTo('wfp_orders?user_id=eq.').every((c) => c.url.includes(`user_id=eq.${USER}`)), 'only the buyer\'s own orders');
  });
  it('needs a signed-in buyer', async () => {
    s.user = null;
    assert.equal((await hit({ action: 'history' })).status, 401);
  });
});

describe('cancel', () => {
  const SUB = 'relio-plan-6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const ENDS = '2026-12-30T10:00:00.000Z';
  const cancel = () => hit({ action: 'cancel' });

  it('answers 404 without a plan', async () => {
    const res = await cancel();
    assert.equal(res.status, 404);
    assert.equal(wfpCalls().length, 0);
  });

  it('answers 401 to a signed-out buyer', async () => {
    s.user = null;
    assert.equal((await cancel()).status, 401);
  });

  it('keeps a month WayForPay renewed today, before the daily check counted it', async () => {
    s.plan = 'creator';
    const today = new Date().toISOString();
    s.subs = [{ id: SUB, price_id: 'wfp_creator', next_billed_at: today, scheduled_change: null }];
    const paidOn = new Date(today);
    const ddmm = `${String(paidOn.getUTCDate()).padStart(2, '0')}.${String(paidOn.getUTCMonth() + 1).padStart(2, '0')}.${paidOn.getUTCFullYear()}`;
    s.regular = (body) => (body.requestType === 'STATUS'
      ? { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Approved', lastPayedDate: ddmm, amount: 25, currency: 'EUR' }
      : { reasonCode: 4100, reason: 'Ok' });
    const res = await cancel();
    assert.equal(res.status, 200);
    assert.ok(new Date(res.json().endsAt) > new Date(Date.now() + 25 * 86_400_000), 'the renewed month is kept');
  });

  it('asks to try again when WayForPay doesn\'t answer, instead of possibly ending a month just paid', async () => {
    s.plan = 'creator';
    s.subs = [{ id: SUB, price_id: 'wfp_creator', next_billed_at: ENDS, scheduled_change: null }];
    s.regular = () => ({});
    const res = await cancel();
    assert.equal(res.status, 502);
    assert.equal(callsTo('subscriptions?id=eq.', 'PATCH').length, 0);
  });

  it('removes the monthly charge and keeps the plan until the paid month ends', async () => {
    s.plan = 'creator';
    s.subs = [{ id: SUB, next_billed_at: ENDS, scheduled_change: null }];
    const res = await cancel();
    assert.equal(res.status, 200);
    assert.deepEqual(res.json(), { endsAt: ENDS });
    const [status, remove] = callsTo('regularApi');
    assert.equal(status.body.requestType, 'STATUS', 'first: was this month already renewed?');
    assert.deepEqual(remove.body, { requestType: 'REMOVE', merchantAccount: 'test_merch', merchantPassword: 'pw', orderReference: SUB });
    const [patch] = callsTo('subscriptions?id=eq.', 'PATCH');
    assert.ok(patch.url.includes(`id=eq.${SUB}&user_id=eq.${USER}`));
    assert.deepEqual(patch.body.scheduled_change, { action: 'cancel', effective_at: ENDS });
  });

  it('answers the existing end date without calling WayForPay when already cancelled', async () => {
    s.subs = [{ id: SUB, next_billed_at: ENDS, scheduled_change: { action: 'cancel', effective_at: ENDS } }];
    const res = await cancel();
    assert.deepEqual(res.json(), { endsAt: ENDS });
    assert.equal(wfpCalls().length, 0);
    assert.equal(callsTo('subscriptions?id=eq.', 'PATCH').length, 0);
  });

  it('answers 502 and changes nothing when WayForPay refuses or does not answer', async () => {
    s.subs = [{ id: SUB, next_billed_at: ENDS, scheduled_change: null }];
    s.regular = () => ({ reasonCode: 1112, reason: 'Invalid merchant password' });
    assert.equal((await cancel()).status, 502);
    s.regular = () => { throw new Error('network down'); };
    assert.equal((await cancel()).status, 502);
    assert.equal(callsTo('subscriptions?id=eq.', 'PATCH').length, 0);
  });
});

describe('methods', () => {
  for (const action of ['checkout', 'notify', 'cancel']) {
    it(`answers 405 to GET and PUT on ${action}`, async () => {
      for (const method of ['GET', 'PUT']) assert.equal((await hit({ method, action })).status, 405);
      assert.equal(s.calls.length, 0);
    });
  }

  it('answers 400 to an unknown action', async () => {
    assert.equal((await hit({ action: 'refund' })).status, 400);
  });
});
