(() => {
  'use strict';
  // Payments go through WayForPay's payment page: the server prices the order and signs it (api/pay.js), this page only sends
  // the buyer there. WayForPay sends them back to /api/pay?action=return, which opens the app.

  const grid = document.getElementById('tiers');
  const status = document.getElementById('pricing-status');
  const tiers = window.PRISM_TIERS;
  const db = window.prismDb;
  if (!grid || !status || !Array.isArray(tiers)) return;

  if (window.PRISM_BILLING_ENABLED !== true) {
    status.textContent = 'Paid plans are not available yet. Beta access uses an account and a usage allowance.';
    status.dataset.kind = 'info';
    return;
  }

  let user = null;
  let hasPlan = false;
  let currentTier = null; // the account's plan (tier1, creator, studio), so its card says "Your plan" and the others offer a switch
  let opening = false;

  function say(message, kind = 'info') {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  const cards = tiers.map((tier) => {
    const card = el('article', tier.badge ? 'info-card highlight' : 'info-card');
    const top = el('div', 'platform-top');
    top.append(el('h3', '', tier.name));
    if (tier.badge) top.append(el('span', 'platform-tag', tier.badge.toUpperCase()));
    const price = el('p', 'price', tier.price ?? '…');
    price.setAttribute('aria-live', 'polite');
    const per = el('span', '', ' / month');
    price.append(per);
    const list = el('ul');
    for (const feature of tier.features) list.append(el('li', '', feature));
    const button = el('button', tier.badge ? 'button button-primary' : 'button button-secondary', 'Subscribe');
    button.type = 'button';
    button.addEventListener('click', () => {
      window.prismTrack?.('plan_selected');
      void subscribe(tier);
    });
    card.append(top, el('p', '', tier.description), price);
    if (tier.trialLabel) card.append(el('p', 'card-eyebrow', tier.trialLabel.toUpperCase()));
    card.append(list, button);
    grid.append(card);
    return { tier, button };
  });

  function label() {
    for (const { button } of cards) {
      button.textContent = !user ? 'Sign in to subscribe' : hasPlan ? 'Switch to this plan' : 'Subscribe';
    }
    // Your own plan and the lower ones can't be bought from here (the server refuses them too).
    const rank = (id) => tiers.findIndex((t) => t.id === id);
    for (const { tier, button } of cards) {
      if (!hasPlan || !currentTier) continue;
      if (tier.id === currentTier) { button.disabled = true; button.textContent = 'Your plan'; }
      else if (rank(tier.id) < rank(currentTier)) { button.disabled = true; button.textContent = 'Lower than your plan'; }
    }
  }

  // The account's plan, as the server decides it (my_plan: Free when there is none).
  async function checkPlan() {
    if (!db || !user) return false;
    const { data, error } = await db.rpc('my_plan');
    if (error) throw error;
    const tier = Array.isArray(data) ? data[0]?.tier : data?.tier;
    currentTier = tiers.some((t) => t.id === tier) ? tier : null;
    return currentTier !== null;
  }

  async function subscribe(tier) {
    if (opening) return;
    opening = true;
    for (const { button } of cards) button.disabled = true;
    try {
      const currentUser = (await db?.auth.getSession())?.data?.session?.user ?? null;
      if (currentUser?.id !== user?.id) hasPlan = false;
      user = currentUser;
      label();
      if (!user) {
        // A sign-out or account switch in another tab must apply before checkout opens.
        location.href = '/login?next=' + encodeURIComponent(`/pricing?plan=${tier.id}`);
        return;
      }
      // Checked again on click: a plan may have been bought in another tab since the page loaded.
      hasPlan = await checkPlan();
      if (hasPlan) {
        label();
        await switchPlan(tier);
        return;
      }
      say('');
      const withPack = await offerPack(tier);
      if (withPack === null) return;
      // The add-on dialog can stay open while another tab signs out, switches accounts, or starts a plan.
      const latestUser = (await db?.auth.getSession())?.data?.session?.user ?? null;
      if (latestUser?.id !== user.id) {
        user = latestUser;
        hasPlan = false;
        label();
        say('Your account changed. Please start checkout again for the current account.', 'error');
        return;
      }
      user = latestUser;
      hasPlan = await checkPlan();
      if (hasPlan) {
        label();
        location.href = '/app/settings/plan';
        return;
      }
      await pay({ kind: 'plan', tier: tier.id, withPack });
    } catch (error) {
      say(`Couldn’t open checkout. ${error.message || 'Please try again.'}`, 'error');
    } finally {
      opening = false;
      for (const { button } of cards) button.disabled = false;
      label();
    }
  }

  /** An upgrade is paid in full today and starts a new month; the old plan's monthly charge stops once it's paid. */
  async function switchPlan(tier) {
    if (tier.id === currentTier) { say(`You’re already on ${tier.name}.`); return; }
    if (tiers.findIndex((t) => t.id === tier.id) < tiers.findIndex((t) => t.id === currentTier)) {
      say('You can only switch to a higher plan. To go lower, cancel and subscribe to the lower plan when your current one ends.', 'error'); return;
    }
    if (!confirm(`Switch to ${tier.name}? You pay ${tier.price} now and a new monthly period starts today. Your current plan’s monthly charge stops.`)) return;
    await pay({ kind: 'plan', tier: tier.id });
  }

  // Packs count for the calendar month they're bought in (usage starts again on the 1st): say until when, and ask late in the month.
  const monthEnd = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() + 1, 0); };
  const until = () => monthEnd().toLocaleDateString(document.documentElement.lang === 'uk' ? 'uk' : undefined, { day: 'numeric', month: 'long' });
  const daysLeft = () => monthEnd().getDate() - new Date().getDate() + 1;

  // The add-on, offered once before checkout: true to add it, false without it, null when the person closes the box.
  const pack = window.PRISM_PACK;
  function offerPack(tier) {
    if (!pack) return Promise.resolve(false);
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'bump';
      dialog.innerHTML = `<form method="dialog" class="bump-body">
          <h3 id="order-title">${tier.name} · ${tier.price} / month</h3>
          <p>Renews monthly until you cancel in Settings › Plan.</p>
          <label class="bump-option"><input type="checkbox" name="pack">
            <span><strong>Add ${pack.minutes} extra video minutes for ${pack.price}</strong>
            <span class="muted">On top of ${tier.name}, until ${until()}. Paid once, no subscription.</span></span></label>
          <strong aria-live="polite" data-total></strong>
          <div class="bump-actions"><button class="button button-secondary" value="cancel" type="submit">Back</button>
            <button class="button button-primary" value="go" type="submit">Continue to checkout</button></div>
        </form>`;
      dialog.setAttribute('aria-labelledby', 'order-title');
      const extra = dialog.querySelector('[name=pack]');
      const total = dialog.querySelector('[data-total]');
      const euros = (value) => Number(value.replace('€', ''));
      const updateTotal = () => {
        const amount = euros(tier.price) + (extra.checked ? euros(pack.price) : 0);
        total.textContent = `Due today · €${amount.toFixed(2)} before tax`;
      };
      extra.addEventListener('change', updateTotal);
      updateTotal();
      document.body.append(dialog);
      dialog.addEventListener('close', () => {
        const go = dialog.returnValue === 'go';
        resolve(go ? dialog.querySelector('[name=pack]').checked : null);
        dialog.remove();
      });
      dialog.showModal();
    });
  }

  /** Asks the server for a signed order, then sends the browser to WayForPay's payment page with it. */
  async function pay(order) {
    say('Opening the secure payment page…');
    const token = (await db?.auth.getSession())?.data?.session?.access_token;
    const response = await fetch('/api/pay?action=checkout', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(order),
    }).catch(() => null);
    const body = await response?.json().catch(() => ({}));
    if (!response?.ok || !body?.url) { say(body?.error || 'Couldn’t open the payment page. Please try again.', 'error'); return; }
    const form = document.createElement('form');
    Object.assign(form, { method: 'POST', action: body.url, acceptCharset: 'utf-8' });
    form.hidden = true;
    for (const [name, value] of Object.entries(body.fields)) {
      for (const item of Array.isArray(value) ? value : [value]) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value: String(item) }));
    }
    document.body.append(form);
    window.prismTrack?.('checkout_opened');
    form.submit();
  }

  async function start() {
    user = (await db?.auth.getSession().catch(() => null))?.data?.session?.user ?? null;
    hasPlan = await checkPlan();
    label();
    say('');
    // /pricing?pack=minutes or ?pack=live (from the app, when minutes or Live hours run out): straight to that pack's checkout.
    const query = new URLSearchParams(location.search);
    const wanted = query.get('pack');
    // /pricing?plan=creator (from the app's Plan tab): straight to that plan's checkout.
    const wantedPlan = cards.find((c) => c.tier.id === query.get('plan'))?.tier;
    // Back from WayForPay's page must not start the purchase again.
    if (wanted || wantedPlan) history.replaceState(null, '', '/pricing');
    if (wanted === 'live' || wanted === 'minutes') await buyPack(wanted);
    else if (wantedPlan) await subscribe(wantedPlan);
  }

  /** A checkout for one pack only: 'minutes' (video minutes) or 'live' (Live hours). */
  async function buyPack(kind) {
    const chosen = kind === 'live' ? window.PRISM_LIVE_PACK : pack;
    if (!chosen) return;
    if (!user) { location.href = '/login?next=' + encodeURIComponent(`/pricing?pack=${kind}`); return; }
    const latestUser = (await db?.auth.getSession())?.data?.session?.user ?? null;
    if (latestUser?.id !== user.id) {
      user = latestUser;
      hasPlan = false;
      label();
      say('Your account changed. Please open the minutes purchase again for the current account.', 'error');
      return;
    }
    user = latestUser;
    const what = kind === 'live' ? `${chosen.hours} extra Live hours` : `${chosen.minutes} extra video minutes`;
    if (daysLeft() <= 7 && !confirm(`${what} count until the end of this month: ${until()}, ${daysLeft() === 1 ? 'today only' : `${daysLeft()} days`}. Buy now for ${chosen.price}?`)) return;
    await pay({ kind });
  }

  start().catch((error) => {
    console.error(error);
    say(`Your plan couldn’t load. ${error?.message || ''} Refresh the page to try again.`, 'error');
  });
})();
