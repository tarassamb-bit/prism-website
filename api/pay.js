// Vercel function: payments with WayForPay.
//   POST ?action=checkout { kind: 'plan'|'minutes'|'live', tier?, withPack? }  (signed in)  { url, fields } for the payment page
//   POST|GET ?action=return    WayForPay sends the buyer back here; the order is checked with WayForPay, then the app opens
//   POST ?action=notify        WayForPay's server notification (serviceUrl); answered with its signed "accept"
//   POST ?action=cancel        (signed in) stops the monthly charge; the plan stays until the paid month ends
//   POST ?action=history       (signed in) { purchases: [{ at, what, amount, currency }] } for Settings › Plan
//   POST ?action=status&order= (signed in) the buyer's own order, re-checked with WayForPay: { payment: done|failed|pending }
// Prices and what a payment buys are decided here and in _wayforpay.js, never by the browser.
const crypto = require('crypto');
const { HttpError, send, fail, requireEnv, supabase, getUser } = require('./_lib');
const W = require('./_wayforpay');

const LIVE_SITE = 'https://relioclips.com';

/**
 * The request body as sent: text, or the object Vercel's helpers parsed from JSON. A form body Vercel parsed is put back
 * together as text: WayForPay sends its JSON as a "form" body, which Vercel splits at every & and = in it.
 */
async function readBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body != null && typeof req.body === 'object' && /x-www-form-urlencoded/i.test(req.headers['content-type'] ?? '')) {
    return Object.entries(req.body).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((item) => (item === '' ? key : `${key}=${item}`))).join('&');
  }
  if (req.body != null) return req.body;
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 100_000) throw new HttpError(413, 'Request too large.'); }
  return text;
}

// Where the buyer comes back to: this site (localhost too, so payments can be tried there). WayForPay's notification only
// reaches the live site; the return and the daily check settle orders anywhere.
function origin(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return `http://${host}`;
  return LIVE_SITE;
}

async function currentPlan(userId) {
  const tier = await supabase('rpc/prism_plan', { method: 'POST', body: JSON.stringify({ p_user: userId }) });
  if (!tier.response.ok) throw new HttpError(502, 'Couldn’t read your plan.');
  const subs = await supabase(`subscriptions?user_id=eq.${userId}&customer_id=eq.wayforpay&status=in.(active,past_due)&select=id,status,price_id,next_billed_at,scheduled_change&order=event_at.desc&limit=1`);
  if (!subs.response.ok || !Array.isArray(subs.body)) throw new HttpError(502, 'Couldn’t read your plan.');
  return { tier: typeof tier.body === 'string' ? tier.body : null, sub: subs.body[0] ?? null };
}

async function checkout(req, res) {
  requireEnv('SUPABASE_SERVICE_ROLE_KEY');
  W.keys();
  const user = await getUser(req);
  let input = await readBody(req);
  if (typeof input === 'string') { try { input = JSON.parse(input || '{}'); } catch { throw new HttpError(400, 'The request is not valid JSON.'); } }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'The request is not valid JSON.');
  // A few open orders an hour is plenty for a person; more would only load the daily check of open orders.
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const open = await supabase(`wfp_orders?user_id=eq.${user.id}&status=in.(created,declined)&created=gte.${encodeURIComponent(since)}&select=order_ref&limit=6`);
  if (!open.response.ok || !Array.isArray(open.body)) throw new HttpError(502, 'Couldn’t start the payment. Please try again.');
  if (open.body.length >= 5) throw new HttpError(429, 'Too many unfinished payments. Please wait an hour, or finish one you started.');
  const kind = input.kind;
  let items, regular = null, tier = null, replaces = null, withPack = false;
  if (kind === 'plan') {
    tier = input.tier;
    const plan = Object.hasOwn(W.PLANS, tier) ? W.PLANS[tier] : null;
    if (!plan) throw new HttpError(400, 'That isn’t one of Relio’s plans.');
    // Recent plan orders are settled first, so one already paid counts as the current plan below.
    // Orders from the last 2 hours: a payment page expires after one (orderLifetime). One still unconfirmed (the buyer went
    // back from WayForPay's page) never blocks a new order: if it is paid later anyway, WayForPay's notify settles it.
    const recent = await supabase(`wfp_orders?user_id=eq.${user.id}&kind=eq.plan&status=in.(created,declined)&created=gte.${encodeURIComponent(new Date(Date.now() - 2 * 3_600_000).toISOString())}&select=order_ref&limit=5`);
    if (!recent.response.ok || !Array.isArray(recent.body)) throw new HttpError(502, 'Couldn’t check your last payment. Please try again.');
    for (const { order_ref: orderRef } of recent.body) {
      await W.settle(orderRef).catch((error) => console.error('Settle before checkout failed:', orderRef, error.message));
    }
    const current = await currentPlan(user.id);
    const currentRank = W.PLANS[current.tier]?.rank ?? 0;
    // Upgrades only: a lower or equal plan would pay again for less.
    // The same plan again only when its last charge failed (past due): paying again with another card keeps it.
    // or when it was cancelled and is running out (resubscribing: its monthly charge is already gone at WayForPay).
    const repay = plan.rank === currentRank && (current.sub?.status === 'past_due' || current.sub?.scheduled_change?.action === 'cancel');
    if (plan.rank <= currentRank && !repay) throw new HttpError(409, plan.rank === currentRank ? 'You’re already on this plan.' : 'You can only switch to a higher plan. To go lower, cancel and subscribe to the lower plan when your current one ends.');
    replaces = current.sub?.id ?? null;
    withPack = input.withPack === true;
    items = [{ name: plan.name, price: plan.price }, ...(withPack ? [{ name: W.PACKS.minutes.name, price: W.PACKS.minutes.price }] : [])];
    regular = plan.price;
  } else if (Object.hasOwn(W.PACKS, kind)) {
    items = [{ name: W.PACKS[kind].name, price: W.PACKS[kind].price }];
  } else throw new HttpError(400, 'Unknown purchase.');

  const orderRef = `relio-${kind}-${crypto.randomUUID()}`;
  const amount = items.reduce((sum, item) => sum + item.price, 0);
  const saved = await supabase('wfp_orders', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
    order_ref: orderRef, user_id: user.id, kind, tier, with_pack: withPack, amount, currency: W.CURRENCY, replaces,
  }) });
  if (!saved.response.ok) throw new HttpError(502, 'Couldn’t start the payment. Please try again.');
  const fields = W.purchaseFields({ orderRef, items, regular, email: user.email,
    returnUrl: `${origin(req)}/api/pay?action=return`, serviceUrl: `${LIVE_SITE}/api/pay?action=notify` });
  send(res, 200, { url: W.PAY_URL, fields });
}

const ORDER = /^relio-(plan|minutes|live)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What the buyer is told about an order: done, failed, or pending (still being confirmed). */
const outcome = (result) => (['paid', 'already paid', 'superseded'].includes(result) ? 'done' : result === 'Declined' || result === 'Expired' ? 'failed' : 'pending');

async function back(req, res) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  const notice = (req.method === 'POST' ? W.parseNotice(await readBody(req)) : null) ?? {};
  const orderRef = String(notice.orderReference ?? query.get('orderReference') ?? '');
  const known = ORDER.test(orderRef);
  const result = known ? await W.settle(orderRef).catch((error) => { console.error('Return settle failed:', error.message); return 'pending'; }) : 'unknown';
  const where = orderRef.startsWith('relio-plan-') ? '/app/settings/plan' : '/app/settings/usage';
  res.statusCode = 303;
  // The order goes along, so the app can keep asking (action=status) while WayForPay is still confirming.
  res.setHeader('Location', `${where}?payment=${outcome(result)}${known ? `&order=${orderRef}` : ''}`);
  res.end();
}

/** The signed-in buyer's paid purchases, newest first: what Settings › Plan lists. Renewals are WayForPay's own receipts. */
async function history(req, res) {
  requireEnv('SUPABASE_SERVICE_ROLE_KEY');
  const user = await getUser(req);
  const { response, body } = await supabase(`wfp_orders?user_id=eq.${user.id}&status=eq.paid&select=kind,tier,with_pack,amount,currency,created&order=created.desc&limit=50`);
  if (!response.ok || !Array.isArray(body)) throw new HttpError(502, 'Couldn’t read your purchases.');
  const what = (order) => (order.kind === 'plan'
    ? `${W.PLANS[order.tier]?.name ?? 'Relio Clips plan'}${order.with_pack ? ` + ${W.PACKS.minutes.amount} extra video minutes` : ''}`
    : W.PACKS[order.kind]?.name ?? 'Relio Clips pack');
  send(res, 200, { purchases: body.map((order) => ({ at: order.created, what: what(order), amount: Number(order.amount), currency: order.currency })) });
}

/** The signed-in buyer's own order, settled from WayForPay's status: what the app asks while a payment is being confirmed. */
async function status(req, res) {
  requireEnv('SUPABASE_SERVICE_ROLE_KEY');
  const user = await getUser(req);
  const orderRef = new URL(req.url, 'http://localhost').searchParams.get('order') ?? '';
  if (!ORDER.test(orderRef)) throw new HttpError(400, 'Unknown order.');
  const mine = await supabase(`wfp_orders?order_ref=eq.${orderRef}&user_id=eq.${user.id}&select=order_ref`);
  if (!mine.response.ok || !Array.isArray(mine.body)) throw new HttpError(502, 'Couldn’t read the order.');
  if (!mine.body.length) throw new HttpError(404, 'Unknown order.');
  send(res, 200, { payment: outcome(await W.settle(orderRef)) });
}

async function notify(req, res) {
  W.keys();
  const notice = W.parseNotice(await readBody(req));
  if (!notice?.orderReference || !W.noticeIsSigned(notice)) throw new HttpError(400, 'Not signed by WayForPay.');
  const orderRef = String(notice.orderReference);
  // A failure to save throws: WayForPay then retries (and the daily job re-checks open orders), so a paid order isn't lost.
  if (orderRef.startsWith('relio-')) {
    if (['Refunded', 'Voided'].includes(notice.transactionStatus)) await W.revoke(orderRef);
    // A refund still in progress: no accept yet, so WayForPay reports it again when it's done.
    else if (notice.transactionStatus === 'RefundInProcessing') throw new HttpError(503, 'Refund not finished yet.');
    else {
      const result = await W.settle(orderRef);
      // Paid for an order that no longer exists (the account was deleted meanwhile): stop its monthly charge at least.
      if (result === 'unknown order' && notice.transactionStatus === 'Approved' && ORDER.test(orderRef) && orderRef.startsWith('relio-plan-')) {
        await W.stopMonthly(orderRef);
        console.error('REFUND NEEDED: payment for a deleted order, monthly charge stopped:', orderRef);
      }
      // WayForPay says paid but its status check doesn't agree yet: no accept, so WayForPay sends it again later.
      if (notice.transactionStatus === 'Approved' && !['paid', 'already paid', 'unknown order'].includes(result)) throw new HttpError(503, 'Payment not confirmed yet.');
    }
  }
  send(res, 200, W.accept(orderRef));
}

async function cancel(req, res) {
  requireEnv('SUPABASE_SERVICE_ROLE_KEY');
  const user = await getUser(req);
  const { sub } = await currentPlan(user.id);
  if (!sub) throw new HttpError(404, 'No plan to cancel.');
  if (sub.scheduled_change?.action === 'cancel') return send(res, 200, { endsAt: sub.scheduled_change.effective_at });
  // A renewal WayForPay charged today, before the daily check counted it, still buys its month.
  const state = await W.regular('STATUS', sub.id).catch(() => null);
  // Without WayForPay's answer, a renewal charged today can't be counted: better to ask again than to end a paid month.
  if (state?.reasonCode == null) throw new HttpError(502, 'WayForPay didn’t answer. Please try again in a moment.');
  const endsAt = W.renewal(sub, state).renewed ? W.plusMonths(new Date(sub.next_billed_at), 1).toISOString() : sub.next_billed_at;
  await W.stopMonthly(sub.id);
  const saved = await supabase(`subscriptions?id=eq.${encodeURIComponent(sub.id)}&user_id=eq.${user.id}`, {
    method: 'PATCH', body: JSON.stringify({ scheduled_change: { action: 'cancel', effective_at: endsAt }, event_at: new Date().toISOString() }),
  });
  if (!saved.response.ok) throw new HttpError(502, 'Cancelled at WayForPay, but couldn’t save it here. Please refresh.');
  send(res, 200, { endsAt });
}

module.exports = async (req, res) => {
  try {
    const action = new URL(req.url, 'http://localhost').searchParams.get('action');
    if (action === 'return') return await back(req, res);
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    if (action === 'checkout') return await checkout(req, res);
    if (action === 'notify') return await notify(req, res);
    if (action === 'cancel') return await cancel(req, res);
    if (action === 'status') return await status(req, res);
    if (action === 'history') return await history(req, res);
    throw new HttpError(400, 'Unknown action.');
  } catch (error) {
    fail(res, error);
  }
};
