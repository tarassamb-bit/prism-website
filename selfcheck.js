// Offline checks for the payment code (WayForPay): run `node selfcheck.js`. No network or real keys needed.
const assert = require('assert');
const crypto = require('crypto');

Object.assign(process.env, {
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', WAYFORPAY_MERCHANT_ACCOUNT: 'test_merch', WAYFORPAY_SECRET_KEY: 'secret', WAYFORPAY_MERCHANT_PASSWORD: 'pw',
});
const W = require('./api/_wayforpay');
const md5 = (text) => crypto.createHmac('md5', 'secret').update(text).digest('hex');

// Fake network: WayForPay's API and Supabase's REST answers, recorded. `fail` makes matching Supabase writes answer 503.
let calls, orders, wfp;
global.fetch = async (url, init = {}) => {
  calls.push({ url, method: init.method ?? 'GET', body: init.body });
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  if (url === 'https://api.wayforpay.com/api') return json(wfp.check);
  if (url === 'https://api.wayforpay.com/regularApi') return json(wfp.regular(JSON.parse(init.body)));
  if (init.method && wfp.fail?.(url)) return json({ message: 'down' }, 503);
  if (url.includes('/rest/v1/wfp_orders?') && !init.method) return json(orders);
  if (url.includes('/rest/v1/wfp_orders') && init.method === 'PATCH') {
    const next = JSON.parse(init.body).status;
    const changed = orders.filter((o) => (url.includes('status=neq.paid') ? o.status !== 'paid' : o.status === 'created'));
    changed.forEach((o) => { o.status = next; });
    return json(changed);
  }
  if (url.includes('/rest/v1/subscriptions?user_id=eq.') && !init.method) return json(wfp.others ?? []);
  if (url.includes('/rest/v1/subscriptions?customer_id=eq.wayforpay')) return json(wfp.subs ?? []);
  return json([], init.method === 'POST' ? 201 : 200);
};
const reset = () => { calls = []; orders = []; wfp = { check: {}, regular: () => ({ reasonCode: 4100, reason: 'Ok' }) }; };
const body = (call) => JSON.parse(call.body);

(async () => {
  reset();
  // The purchase signature: values joined by ";" in WayForPay's order: names, then counts, then prices.
  const now = new Date(Date.UTC(2026, 0, 31, 12));
  const fields = W.purchaseFields({ orderRef: 'relio-plan-1', items: [{ name: 'Plan', price: 25 }, { name: 'Pack', price: 5 }], regular: 25,
    email: 'a@b.c', returnUrl: 'https://relioclips.com/api/pay?action=return', serviceUrl: 'https://relioclips.com/api/pay?action=notify', now });
  assert.strictEqual(fields.merchantSignature, md5(`test_merch;relioclips.com;relio-plan-1;${Math.floor(now / 1000)};30;EUR;Plan;Pack;1;1;25;5`));
  assert.strictEqual(fields.amount, 30, 'a plan with a pack charges both today');
  assert.strictEqual(fields.regularAmount, 25, 'but only the plan every month');
  assert.strictEqual(fields.regularMode, 'monthly');
  assert.strictEqual(fields.dateNext, '28.02.2026', '31 January + 1 month is the end of February, not March');
  assert.strictEqual(W.purchaseFields({ orderRef: 'relio-minutes-1', items: [{ name: 'Pack', price: 5 }], regular: null }).regularMode, undefined, 'packs are paid once');
  console.log('PASS purchase fields and signature');

  // Notifications: only WayForPay's signature counts; the answer is signed too.
  const notice = { merchantAccount: 'test_merch', orderReference: 'relio-plan-1', amount: 30, currency: 'EUR', authCode: '541963', cardPan: '41****8217', transactionStatus: 'Approved', reasonCode: 1100 };
  notice.merchantSignature = md5('test_merch;relio-plan-1;30;EUR;541963;41****8217;Approved;1100');
  assert.ok(W.noticeIsSigned(notice));
  assert.ok(!W.noticeIsSigned({ ...notice, amount: 3000 }), 'a changed amount breaks the signature');
  assert.ok(!W.noticeIsSigned({ ...notice, merchantSignature: undefined }));
  assert.deepStrictEqual(W.parseNotice(JSON.stringify(notice)).orderReference, 'relio-plan-1');
  assert.deepStrictEqual(W.parseNotice(new URLSearchParams({ [JSON.stringify(notice)]: '' }).toString()).orderReference, 'relio-plan-1', 'JSON sent as a form key');
  const answer = W.accept('relio-plan-1', 1_700_000_000_000);
  assert.deepStrictEqual(answer, { orderReference: 'relio-plan-1', status: 'accept', time: 1_700_000_000, signature: md5('relio-plan-1;accept;1700000000') });
  console.log('PASS notifications and the signed answer');

  // Settling: WayForPay's CHECK_STATUS decides; every write happens before the order is marked paid.
  const order = { order_ref: 'relio-plan-1', user_id: 'u1', kind: 'plan', tier: 'creator', with_pack: true, amount: 30, currency: 'EUR', replaces: 'relio-plan-old', status: 'created' };
  reset(); orders = [{ ...order }]; wfp.check = { transactionStatus: 'Approved', amount: 30, currency: 'EUR' }; wfp.others = [{ id: 'relio-plan-old' }, { id: 'relio-plan-stray' }];
  assert.strictEqual(await W.settle('relio-plan-1', now), 'paid');
  const removed = calls.filter((c) => c.url.endsWith('/regularApi')).map((c) => body(c));
  assert.deepStrictEqual(removed.map((r) => [r.requestType, r.orderReference]), [['REMOVE', 'relio-plan-old'], ['REMOVE', 'relio-plan-stray']], 'every other plan of the account stops charging');
  assert.ok(calls.some((c) => c.url.includes('subscriptions?id=eq.relio-plan-old') && body(c).status === 'canceled'));
  const subRow = calls.find((c) => c.url.includes('/subscriptions?on_conflict=id'));
  assert.strictEqual(body(subRow).price_id, 'wfp_creator');
  assert.ok(calls.some((c) => c.url.includes('/minute_packs?on_conflict') && body(c).minutes === 100), 'the pack bought with the plan is added');
  const order1 = calls.findIndex((c) => c.url.includes('/wfp_orders?') && c.method === 'PATCH');
  assert.ok(order1 > calls.indexOf(subRow), 'marked paid only after the plan is saved');
  assert.strictEqual(await W.settle('relio-plan-1', now), 'already paid', 'a second notification changes nothing');

  // A failed save keeps the order open, so WayForPay's retry applies it.
  reset(); orders = [{ ...order }]; wfp.check = { transactionStatus: 'Approved', amount: 30, currency: 'EUR' }; wfp.fail = (url) => url.includes('/subscriptions?on_conflict=id');
  await assert.rejects(W.settle('relio-plan-1', now));
  assert.strictEqual(orders[0].status, 'created');
  wfp.fail = null;
  assert.strictEqual(await W.settle('relio-plan-1', now), 'paid', 'the retry saves the plan');

  // WayForPay refusing to stop the old plan stops everything: no plan is marked ended while it still charges.
  reset(); orders = [{ ...order }]; wfp.check = { transactionStatus: 'Approved', amount: 30, currency: 'EUR' }; wfp.others = [{ id: 'relio-plan-old' }];
  wfp.regular = () => ({ reasonCode: 1113, reason: 'Wrong password' });
  await assert.rejects(W.settle('relio-plan-1', now));
  assert.ok(!calls.some((c) => c.url.includes('subscriptions?id=eq.relio-plan-old')));
  assert.strictEqual(orders[0].status, 'created');

  // Declined first, then paid with another card on the same order: applied.
  reset(); orders = [{ ...order, status: 'declined' }]; wfp.check = { transactionStatus: 'Approved', amount: 30, currency: 'EUR' };
  assert.strictEqual(await W.settle('relio-plan-1', now), 'paid');
  assert.strictEqual(orders[0].status, 'paid');

  reset(); orders = [{ ...order }]; wfp.check = { transactionStatus: 'Approved', amount: 3, currency: 'EUR' };
  assert.strictEqual(await W.settle('relio-plan-1', now), 'mismatch');
  assert.ok(!calls.some((c) => c.url.includes('/subscriptions')), 'a different amount at WayForPay is never applied');
  reset(); orders = [{ ...order }]; wfp.check = { transactionStatus: 'Declined' };
  assert.strictEqual(await W.settle('relio-plan-1', now), 'Declined');
  assert.strictEqual(orders[0].status, 'declined');
  console.log('PASS settling: writes before the claim, other plans stopped, retries, declined then paid, amount check');

  // Refunds and voids take back what was bought.
  reset(); orders = [{ ...order, status: 'paid' }]; wfp.check = { transactionStatus: 'Refunded' };
  assert.strictEqual(await W.revoke('relio-plan-1', now), 'refunded');
  assert.ok(calls.some((c) => c.url.endsWith('/regularApi') && body(c).requestType === 'REMOVE' && body(c).orderReference === 'relio-plan-1'));
  assert.ok(calls.some((c) => c.url.includes('subscriptions?id=eq.relio-plan-1') && body(c).status === 'canceled'));
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/minute_packs?transaction_id=eq.relio-plan-1')));
  reset(); orders = [{ ...order, status: 'paid' }]; wfp.check = { transactionStatus: 'Approved' };
  assert.strictEqual(await W.revoke('relio-plan-1', now), 'Approved', 'a refund notice is only acted on when WayForPay confirms it');
  console.log('PASS refunds');

  // The daily plan check: only a fresh renewal at the plan's own price extends a plan, by exactly one month.
  reset();
  const day = (offset) => new Date(now.getTime() + offset * 86_400_000).toISOString();
  const ddmm = (offset) => { const d = new Date(now.getTime() + offset * 86_400_000); return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`; };
  const plan = (id, extra = {}) => ({ id, user_id: `user-${id}`, status: 'active', price_id: 'wfp_creator', next_billed_at: day(-1), ...extra });
  wfp.subs = [
    plan('renewed'), plan('cheap'), plan('yearly-far'), plan('declined', { next_billed_at: day(1) }), plan('lapsed', { next_billed_at: day(-6) }),
    plan('removed-paid', { next_billed_at: day(10) }), plan('unknown-paid', { next_billed_at: day(10) }), plan('wrong-password', { next_billed_at: day(2) }),
    plan('ended', { scheduled_change: { action: 'cancel', effective_at: day(-1) } }),
  ];
  const answers = {
    renewed: { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Approved', lastPayedDate: ddmm(-1), amount: 25, currency: 'EUR', nextPaymentDate: '01.01.2036' },
    cheap: { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Approved', lastPayedDate: ddmm(-1), amount: 0.01, currency: 'EUR' },
    'yearly-far': { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Approved', lastPayedDate: ddmm(-200), amount: 25, currency: 'EUR' },
    declined: { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Declined', amount: 25, currency: 'EUR' },
    lapsed: { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Declined', amount: 25, currency: 'EUR' },
    'removed-paid': { reasonCode: 4100, status: 'Removed' },
    'unknown-paid': { reasonCode: 4102, reason: 'Rule is not found' },
    'wrong-password': { reasonCode: 1113, reason: 'Wrong password' },
  };
  const asked = [];
  const result = await W.syncPlans(now, async (type, id) => { asked.push([type, id]); return type === 'STATUS' ? answers[id] : { reasonCode: 4100 }; });
  const patch = (id) => { const c = calls.find((x) => x.url.includes(`subscriptions?id=eq.${id}`)); return c ? body(c) : null; };
  assert.strictEqual(patch('renewed').next_billed_at, new Date(Date.UTC(2026, 1, 28, 12)).toISOString(), 'one month on from the paid date, whatever next date WayForPay reports');
  assert.strictEqual(patch('cheap'), null, 'a renewal for less than the plan price never extends it');
  assert.strictEqual(patch('yearly-far'), null, 'an old payment never extends it');
  assert.strictEqual(patch('declined').status, 'canceled', 'monthly charge declined: ended at once');
  assert.ok(asked.some(([type, id]) => type === 'REMOVE' && id === 'declined'), 'and its monthly charge stopped');
  assert.strictEqual(patch('lapsed').status, 'canceled', 'declined and past the paid month: ended');
  assert.ok(asked.some(([type, id]) => type === 'REMOVE' && id === 'lapsed'), 'and its monthly charge stopped');
  assert.strictEqual(patch('removed-paid').scheduled_change.action, 'cancel', 'removed at WayForPay: kept until the paid month ends');
  assert.strictEqual(patch('unknown-paid').scheduled_change.action, 'cancel', 'no monthly charge at WayForPay: kept until the paid month ends');
  assert.strictEqual(patch('wrong-password'), null, 'a WayForPay error is not a cancellation');
  assert.strictEqual(patch('ended').status, 'canceled');
  assert.deepStrictEqual(result, { checked: 9, changed: 6 });
  console.log('PASS daily plan check');

  // Never ends a plan while WayForPay may still charge it; keeps a renewal paid just before a stop; one plan per account.
  reset();
  wfp.subs = [
    plan('silent', { next_billed_at: day(-10) }), plan('stuck', { next_billed_at: day(-10) }),
    plan('renewed-then-removed', { next_billed_at: day(-1) }),
    plan('higher', { user_id: 'twice', price_id: 'wfp_studio', next_billed_at: day(20) }), plan('lower', { user_id: 'twice', price_id: 'wfp_tier1', next_billed_at: day(20) }),
  ];
  const second = {
    silent: null, // no answer at all
    stuck: { reasonCode: 4100, status: 'Active', lastPayedStatus: 'Declined' },
    'renewed-then-removed': { reasonCode: 4100, status: 'Removed', lastPayedStatus: 'Approved', lastPayedDate: ddmm(-1), amount: 25, currency: 'EUR' },
  };
  const removes = [];
  await W.syncPlans(now, async (type, id) => {
    if (type === 'REMOVE') { removes.push(id); return id === 'stuck' ? { reasonCode: 1113, reason: 'Wrong password' } : { reasonCode: 4100 }; }
    return second[id] ?? null;
  });
  assert.strictEqual(patch('silent'), null, 'no answer from WayForPay: kept, checked tomorrow');
  assert.strictEqual(patch('stuck'), null, 'WayForPay refused to stop the charge: kept');
  assert.strictEqual(patch('renewed-then-removed').scheduled_change.effective_at, new Date(Date.UTC(2026, 1, 28, 12)).toISOString(), 'the month paid just before the stop is kept');
  assert.strictEqual(patch('lower').status, 'canceled', 'two plans on one account: the lower one stops');
  assert.strictEqual(patch('higher'), null);
  assert.ok(removes.includes('lower'));
  console.log('PASS daily check never ends a plan WayForPay may still charge');

  // A late order for a lower plan never replaces a higher one: its own monthly charge stops instead.
  reset(); orders = [{ ...order, tier: 'tier1', with_pack: false, amount: 9 }]; wfp.check = { transactionStatus: 'Approved', amount: 9, currency: 'EUR' };
  wfp.others = [{ id: 'relio-plan-studio', price_id: 'wfp_studio' }];
  assert.strictEqual(await W.settle('relio-plan-1', now), 'superseded');
  assert.ok(calls.some((c) => c.url.endsWith('/regularApi') && body(c).orderReference === 'relio-plan-1' && body(c).requestType === 'REMOVE'));
  assert.ok(!calls.some((c) => c.url.includes('subscriptions?id=eq.relio-plan-studio')), 'the higher plan is untouched');
  assert.ok(!calls.some((c) => c.url.includes('/subscriptions?on_conflict=id')));
  console.log('PASS a late lower order never replaces a higher plan');

  // Open (and declined) orders are settled from WayForPay's status, so a missed return or notification still applies a payment.
  reset();
  orders = [{ order_ref: 'relio-live-1' }, { order_ref: 'relio-live-2' }];
  const outcome = await W.settleOpen(now, async (ref) => (ref === 'relio-live-1' ? 'paid' : 'Declined'));
  assert.deepStrictEqual(outcome, { paid: 1, Declined: 1 });
  assert.ok(calls[0].url.includes('status=in.(created,declined)'), 'open and declined orders from the last days');
  console.log('PASS open orders settled daily');
})().catch((error) => { console.error(error); process.exit(1); });
