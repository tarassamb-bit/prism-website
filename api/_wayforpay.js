// WayForPay for Relio: prices, signatures and the calls the pay endpoint and the daily job make. The keys stay on the server
// (WAYFORPAY_MERCHANT_ACCOUNT, WAYFORPAY_SECRET_KEY, WAYFORPAY_MERCHANT_PASSWORD). Docs: https://wiki.wayforpay.com/en
const crypto = require('crypto');
const { HttpError, supabase, misconfigured } = require('./_lib');

const PAY_URL = 'https://secure.wayforpay.com/pay';
const API_URL = 'https://api.wayforpay.com/api';
const REGULAR_URL = 'https://api.wayforpay.com/regularApi';
const DOMAIN = 'relioclips.com';
const CURRENCY = 'EUR';

// The only prices WayForPay is ever asked to charge. Keep equal to pricing-tiers.js and the app's pack buttons.
const PLANS = {
  tier1: { name: 'Relio Clips Tier 1 (monthly)', price: 9, rank: 1 },
  creator: { name: 'Relio Clips Creator (monthly)', price: 25, rank: 2 },
  studio: { name: 'Relio Clips Studio (monthly)', price: 99, rank: 3 },
};
const PACKS = {
  minutes: { name: 'Relio Clips: 100 extra video minutes', price: 5, table: 'minute_packs', field: 'minutes', amount: 100 },
  live: { name: 'Relio Clips: 10 extra Live hours', price: 3, table: 'live_packs', field: 'hours', amount: 10 },
};
const priceIdOf = (tier) => `wfp_${tier}`;
const DAY = 86_400_000;
const tierOf = (priceId) => (typeof priceId === 'string' && priceId.startsWith('wfp_') ? priceId.slice(4) : null);

function keys() {
  const account = process.env.WAYFORPAY_MERCHANT_ACCOUNT, secret = process.env.WAYFORPAY_SECRET_KEY, password = process.env.WAYFORPAY_MERCHANT_PASSWORD;
  if (!account || !secret || !password) throw misconfigured('missing WAYFORPAY_MERCHANT_ACCOUNT, WAYFORPAY_SECRET_KEY or WAYFORPAY_MERCHANT_PASSWORD.');
  return { account, secret, password };
}

/** WayForPay's merchantSignature: HMAC-MD5 with the secret key over the values joined by ";". */
const sign = (parts, secret = keys().secret) => crypto.createHmac('md5', secret).update(parts.map(String).join(';'), 'utf8').digest('hex');
/** Constant-time check of a signature WayForPay sent. */
function signedBy(expected, given) {
  const a = Buffer.from(String(expected)), b = Buffer.from(String(given ?? ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const ddmmyyyy = (date) => `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}.${date.getUTCFullYear()}`;
function plusMonths(date, months) {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + months);
  // 31 January + 1 month must not land in March.
  if (next.getUTCDate() !== date.getUTCDate()) next.setUTCDate(0);
  return next;
}

/**
 * The fields of a hosted payment page (POST to PAY_URL). `items`: [{ name, price }]; `regular`: the monthly amount for a
 * plan (WayForPay then charges the card every month itself), or null for a one-off pack.
 */
function purchaseFields({ orderRef, items, regular, email, returnUrl, serviceUrl, now = new Date() }) {
  const { account, secret } = keys();
  const amount = items.reduce((sum, item) => sum + item.price, 0);
  const orderDate = Math.floor(now.getTime() / 1000);
  const fields = {
    merchantAccount: account, merchantDomainName: DOMAIN, merchantTransactionSecureType: 'AUTO', merchantAuthType: 'SimpleSignature',
    orderReference: orderRef, orderDate, amount, currency: CURRENCY, language: 'EN', returnUrl, serviceUrl,
    // An abandoned payment page expires after an hour, so it can't block the next purchase for long.
    orderLifetime: 3600,
    'productName[]': items.map((item) => item.name), 'productPrice[]': items.map((item) => item.price), 'productCount[]': items.map(() => 1),
    ...(email && { clientEmail: email }),
    ...(regular && {
      regularMode: 'monthly', regularAmount: regular, regularOn: 1, regularBehavior: 'preset',
      dateNext: ddmmyyyy(plusMonths(now, 1)), dateEnd: ddmmyyyy(plusMonths(now, 120)),
    }),
  };
  fields.merchantSignature = sign([account, DOMAIN, orderRef, orderDate, amount, CURRENCY,
    ...fields['productName[]'], ...fields['productCount[]'], ...fields['productPrice[]']], secret);
  return fields;
}

async function post(url, body) {
  let response, data;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    data = await response.json();
  } catch {
    throw new HttpError(502, 'WayForPay didn’t respond. Please try again.');
  }
  return data ?? {};
}

/** The order's state at WayForPay, read from WayForPay itself: { transactionStatus, amount, currency, ... }. */
async function checkStatus(orderRef) {
  const { account, secret } = keys();
  return post(API_URL, { transactionType: 'CHECK_STATUS', merchantAccount: account, orderReference: orderRef,
    merchantSignature: sign([account, orderRef], secret), apiVersion: 1 });
}

/** The monthly payment started by `orderRef`: requestType STATUS, SUSPEND, RESUME or REMOVE. */
async function regular(requestType, orderRef) {
  const { account, password } = keys();
  return post(REGULAR_URL, { requestType, merchantAccount: account, merchantPassword: password, orderReference: orderRef });
}

/** regularApi answers that mean the monthly charge is gone: 4100 Ok, 4102 no such regular payment, 4107 already removed. */
const STOPPED = new Set([4100, 4102, 4107]);
/** Stops a plan's monthly charge at WayForPay; throws if WayForPay doesn't confirm, so the caller never pretends it stopped. */
async function stopMonthly(orderRef, ask = regular) {
  const answer = await ask('REMOVE', orderRef);
  if (!STOPPED.has(Number(answer?.reasonCode))) throw new HttpError(502, `WayForPay couldn’t stop the monthly charge: ${answer?.reason || 'no answer'}.`);
}

/**
 * WayForPay's notification: JSON, or JSON sent as the single key of a form body. `input` is the raw text, or the object
 * Vercel already parsed (which, for that form body, is { "<the JSON>": "" }).
 */
function parseNotice(input) {
  let value = input;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = Object.fromEntries(new URLSearchParams(value)); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (!('orderReference' in value) && keys.length === 1 && keys[0].trimStart().startsWith('{')) {
    try { return JSON.parse(keys[0]); } catch { return null; }
  }
  return value;
}

/** Whether a notification (or a return to returnUrl) really comes from WayForPay. */
function noticeIsSigned(notice) {
  const parts = [notice.merchantAccount, notice.orderReference, notice.amount, notice.currency, notice.authCode, notice.cardPan,
    notice.transactionStatus, notice.reasonCode];
  return signedBy(sign(parts.map((value) => value ?? '')), notice.merchantSignature);
}

/** The answer WayForPay waits for after a notification; without it, it retries for 4 days. */
function accept(orderRef, now = Date.now()) {
  const time = Math.floor(now / 1000);
  return { orderReference: orderRef, status: 'accept', time, signature: sign([orderRef, 'accept', time]) };
}

async function readOrder(orderRef) {
  const { response, body } = await supabase(`wfp_orders?order_ref=eq.${encodeURIComponent(orderRef)}&select=*`);
  if (!response.ok || !Array.isArray(body)) throw new HttpError(502, 'Couldn’t read the order.');
  return body[0] ?? null;
}

async function write(path, init, what) {
  const { response, text } = await supabase(path, init);
  if (!response.ok) throw new HttpError(502, `Couldn’t save ${what} (Supabase ${response.status}: ${text}).`);
}

/**
 * Applies a paid order: WayForPay's own CHECK_STATUS decides, never what the browser or a notification claims.
 * A plan becomes the account's one plan (every other WayForPay plan of the account stops charging and ends); a pack adds
 * its minutes or hours. Every write repeats safely and the order is marked paid only after all of them, so a failure
 * anywhere leaves it open for the next try (WayForPay's retry, the return, or the daily job).
 */
async function settle(orderRef, now = new Date()) {
  const order = await readOrder(orderRef);
  if (!order) return 'unknown order';
  if (order.status === 'paid') return 'already paid';
  const status = await checkStatus(orderRef);
  if (status.transactionStatus !== 'Approved') {
    // A declined try stays open: the buyer may pay the same order with another card a moment later.
    if (['Declined', 'Expired'].includes(status.transactionStatus)) {
      await supabase(`wfp_orders?order_ref=eq.${encodeURIComponent(orderRef)}&status=eq.created`, { method: 'PATCH', body: JSON.stringify({ status: 'declined' }) });
    }
    return status.transactionStatus || 'pending';
  }
  if (Number(status.amount) !== Number(order.amount) || status.currency !== order.currency) {
    console.error('WayForPay approved a different amount than ordered:', orderRef, status.amount, status.currency, 'ordered', order.amount, order.currency);
    return 'mismatch';
  }

  if (order.kind === 'plan') {
    const others = await supabase(`subscriptions?user_id=eq.${order.user_id}&customer_id=eq.wayforpay&status=in.(active,past_due)&id=neq.${encodeURIComponent(orderRef)}&select=id,price_id`);
    if (!others.response.ok || !Array.isArray(others.body)) throw new HttpError(502, 'Couldn’t read the account’s plans.');
    const rank = PLANS[order.tier]?.rank ?? 0;
    if (others.body.some((other) => (PLANS[tierOf(other.price_id)]?.rank ?? 0) > rank)) {
      // Paid late, for a lower plan than the one the account already has (two tabs, or a retried order): keep the higher plan,
      // stop this order's monthly charge, and leave it for a manual refund.
      await stopMonthly(orderRef);
      console.error('REFUND NEEDED: plan order paid under a higher plan, monthly charge stopped:', orderRef, order.user_id, order.amount, order.currency);
      await write(`wfp_orders?order_ref=eq.${encodeURIComponent(orderRef)}&status=neq.paid`, { method: 'PATCH', body: JSON.stringify({ status: 'paid' }) }, 'the payment');
      return 'superseded';
    }
    for (const { id } of others.body) {
      // Stopped at WayForPay first: a plan marked ended here while WayForPay still charges it would bill the card forever.
      await stopMonthly(id);
      await write(`subscriptions?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'canceled', scheduled_change: null, event_at: now.toISOString() }) }, 'the old plan');
    }
    const row = { id: orderRef, user_id: order.user_id, customer_id: 'wayforpay', price_id: priceIdOf(order.tier), status: 'active',
      // From the order's time, like WayForPay's own first monthly charge (dateNext), not from when this runs (up to 3 days later).
      next_billed_at: plusMonths(new Date(order.created ?? now), 1).toISOString(), scheduled_change: null, event_at: now.toISOString() };
    await write('subscriptions?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) }, 'the plan');
  }
  const pack = order.kind === 'plan' ? (order.with_pack ? 'minutes' : null) : order.kind;
  if (pack) {
    const { table, field, amount } = PACKS[pack];
    await write(`${table}?on_conflict=transaction_id`, { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ transaction_id: orderRef, user_id: order.user_id, [field]: amount }) }, 'the pack');
  }
  await write(`wfp_orders?order_ref=eq.${encodeURIComponent(orderRef)}&status=neq.paid`, { method: 'PATCH', body: JSON.stringify({ status: 'paid' }) }, 'the payment');
  return 'paid';
}

/** A paid order WayForPay later refunded or voided (confirmed with CHECK_STATUS): the plan ends now, a pack is taken back. */
async function revoke(orderRef, now = new Date()) {
  const order = await readOrder(orderRef);
  if (!order || order.status !== 'paid') return 'not paid';
  const status = await checkStatus(orderRef);
  if (!['Refunded', 'Voided'].includes(status.transactionStatus)) return status.transactionStatus || 'unknown';
  if (order.kind === 'plan') {
    await stopMonthly(orderRef);
    await write(`subscriptions?id=eq.${encodeURIComponent(orderRef)}`, { method: 'PATCH', body: JSON.stringify({ status: 'canceled', scheduled_change: null, event_at: now.toISOString() }) }, 'the refunded plan');
  }
  const pack = order.kind === 'plan' ? (order.with_pack ? 'minutes' : null) : order.kind;
  if (pack) await write(`${PACKS[pack].table}?transaction_id=eq.${encodeURIComponent(orderRef)}`, { method: 'DELETE' }, 'the refunded pack');
  return 'refunded';
}

/** WayForPay dates arrive as Unix seconds or as DD.MM.YYYY. */
function wfpDate(value) {
  if (value == null || value === '') return null;
  if (/^\d{9,}$/.test(String(value))) return new Date(Number(value) * 1000);
  const match = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(String(value));
  return match ? new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1]))) : null;
}

/**
 * What WayForPay's STATUS answer says about a plan's renewal: `fresh` when its last charge succeeded around the end of the
 * paid month, `rightPrice` when that charge was the plan's own price in euros. The monthly fields are posted by the buyer's
 * browser, so only both together count as a renewal.
 */
function renewal(sub, state, now = new Date()) {
  const plan = PLANS[tierOf(sub.price_id)];
  const paidUntil = new Date(sub.next_billed_at);
  const lastPaid = state && state.reasonCode != null ? wfpDate(state.lastPayedDate) : null;
  const fresh = Boolean(state?.lastPayedStatus === 'Approved' && lastPaid && lastPaid >= new Date(paidUntil.getTime() - 3 * DAY) && lastPaid.getTime() <= now.getTime() + DAY);
  const rightPrice = Boolean(plan && Number(state?.amount) === plan.price && state?.currency === CURRENCY);
  return { fresh, rightPrice, renewed: fresh && rightPrice };
}

// A plan whose month ran out without a confirmed renewal ends this many days later (a retried card gets time to pay).
const GRACE_DAYS = 5;

/**
 * The daily check of WayForPay plans that are due (from the cleanup cron). A plan only lives on when WayForPay confirms a
 * fresh renewal for the plan's own price, in euros; then it gains exactly one month. The monthly fields are posted by the
 * buyer's browser, so nothing else WayForPay reports (next date, amount) is trusted to extend a plan.
 * A plan only ever ends once WayForPay confirms its monthly charge is stopped: ending it while WayForPay still charges
 * would bill a customer with no plan. Anything unclear (no answer, an unknown error) is logged and checked again tomorrow.
 */
async function syncPlans(now = new Date(), ask = regular, budgetMs = 150_000) {
  // Only plans that can change today: due within 3 days, past due, or ending.
  const soon = new Date(now.getTime() + 3 * DAY).toISOString();
  const { response, body } = await supabase(`subscriptions?customer_id=eq.wayforpay&status=in.(active,past_due)&or=(next_billed_at.lte.${encodeURIComponent(soon)},status.eq.past_due,scheduled_change.not.is.null)&select=id,user_id,status,price_id,next_billed_at,scheduled_change&order=next_billed_at.asc&limit=1000`);
  if (!response.ok || !Array.isArray(body)) throw new HttpError(502, 'Couldn’t read the plans.');
  const started = Date.now();
  let changed = 0, skipped = 0;
  const end = async (sub) => {
    try { await stopMonthly(sub.id, ask); return true; } catch (error) { console.error('Plan kept: WayForPay did not confirm its monthly charge stopped:', sub.id, error.message); return false; }
  };
  for (const sub of body) {
    if (Date.now() - started > budgetMs) { skipped++; continue; }
    const paidUntil = new Date(sub.next_billed_at);
    const endsAt = sub.scheduled_change?.action === 'cancel' ? new Date(sub.scheduled_change.effective_at) : null;
    let patch = null;
    if (endsAt) {
      if (endsAt <= now && await end(sub)) patch = { status: 'canceled', scheduled_change: null };
    } else {
      const state = await ask('STATUS', sub.id).catch(() => null);
      const code = state?.reasonCode != null ? Number(state.reasonCode) : null;
      // 4102 no such payment, 4106 completed, 4107 removed. Any other error (e.g. a wrong password) says nothing about the plan.
      const known = [4100, 4102, 4106, 4107].includes(code);
      if (!known) console.error('WayForPay plan status unknown, checked again tomorrow:', sub.id, state?.reasonCode, state?.reason);
      const stopped = [4102, 4106, 4107].includes(code) || (code === 4100 && ['Removed', 'Suspended', 'Completed'].includes(state.status));
      const { fresh, rightPrice, renewed } = known ? renewal(sub, state, now) : { fresh: false, rightPrice: false, renewed: false };
      if (fresh && !rightPrice) console.error('WayForPay renewal with a different amount, plan not extended:', sub.id, state.amount, state.currency, state.mode);
      if (stopped) {
        // Stopped at WayForPay: a renewal it charged just before still buys its month. A suspended payment could resume, so
        // it is removed for good first.
        const until = renewed ? plusMonths(paidUntil, 1) : paidUntil;
        if (state.status !== 'Suspended' || await end(sub)) {
          patch = until > now ? { scheduled_change: { action: 'cancel', effective_at: until.toISOString() }, ...(renewed && { next_billed_at: until.toISOString(), status: 'active' }) } : { status: 'canceled' };
        }
      } else if (renewed) patch = { status: 'active', next_billed_at: plusMonths(paidUntil, 1).toISOString() };
      // The monthly charge was declined (no money on the card): the plan ends now, and WayForPay stops trying to charge it.
      else if (code === 4100 && state.lastPayedStatus === 'Declined' && now >= new Date(paidUntil.getTime() - DAY)) {
        if (await end(sub)) patch = { status: 'canceled' };
      }
      else if (code === 4100 && now.getTime() > paidUntil.getTime() + GRACE_DAYS * DAY) {
        // Still charging per WayForPay, but no renewal it confirms: stop the charge, then end the plan.
        if (state.lastPayedStatus === 'Approved' && !wfpDate(state.lastPayedDate)) console.error('WayForPay payment date unreadable, plan kept:', sub.id, state.lastPayedDate);
        else if (await end(sub)) patch = { status: 'canceled' };
      }
    }
    if (!patch) continue;
    // Only a plan still active or past due: an upgrade may have ended it while this ran.
    const { response: saved } = await supabase(`subscriptions?id=eq.${encodeURIComponent(sub.id)}&status=in.(active,past_due)`, { method: 'PATCH', body: JSON.stringify({ ...patch, event_at: now.toISOString() }) });
    if (saved.ok) changed++;
    else console.error('Plan not updated:', sub.id, saved.status);
  }
  // One plan per account: if two are active (two orders settled at the same moment), the highest stays.
  const all = await supabase('subscriptions?customer_id=eq.wayforpay&status=in.(active,past_due)&select=id,user_id,price_id,event_at&limit=5000');
  if (all.response.ok && Array.isArray(all.body)) {
    const byUser = new Map();
    for (const sub of all.body) byUser.set(sub.user_id, [...(byUser.get(sub.user_id) ?? []), sub]);
    for (const subs of byUser.values()) {
      if (subs.length < 2) continue;
      subs.sort((a, b) => (PLANS[tierOf(b.price_id)]?.rank ?? 0) - (PLANS[tierOf(a.price_id)]?.rank ?? 0) || String(b.event_at).localeCompare(String(a.event_at)));
      for (const extra of subs.slice(1)) {
        console.error('Second active plan on one account, stopping it (refund check):', extra.id, extra.user_id);
        if (await end(extra)) {
          const { response: saved } = await supabase(`subscriptions?id=eq.${encodeURIComponent(extra.id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'canceled', scheduled_change: null, event_at: now.toISOString() }) });
          if (saved.ok) changed++;
        }
      }
    }
  }
  return { checked: body.length, changed, ...(skipped && { skipped }) };
}

/**
 * Orders still open (or declined, which the buyer may still pay) from the last 3 days, settled from WayForPay's own status:
 * a missed notification or return costs nothing. Bounded, so a flood of unpaid orders can't hold up the daily job.
 */
async function settleOpen(now = new Date(), settleOne = settle, budgetMs = 60_000) {
  const since = new Date(now.getTime() - 3 * DAY).toISOString();
  const { response, body } = await supabase(`wfp_orders?status=in.(created,declined)&created=gte.${encodeURIComponent(since)}&select=order_ref&order=created.asc&limit=200`);
  if (!response.ok || !Array.isArray(body)) throw new HttpError(502, 'Couldn’t read the open orders.');
  const started = Date.now();
  const results = {};
  for (const { order_ref: orderRef } of body) {
    if (Date.now() - started > budgetMs) { results.skipped = (results.skipped ?? 0) + 1; continue; }
    const result = await settleOne(orderRef, now).catch(() => 'error');
    results[result] = (results[result] ?? 0) + 1;
  }
  return results;
}

module.exports = { PLANS, PACKS, CURRENCY, PAY_URL, GRACE_DAYS, priceIdOf, tierOf, keys, sign, signedBy, purchaseFields, checkStatus, regular,
  stopMonthly, renewal, parseNotice, noticeIsSigned, accept, settle, revoke, syncPlans, settleOpen, plusMonths, wfpDate };
