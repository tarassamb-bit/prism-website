// Checkout regressions against the real browser script (pricing.js), with a fake page and fake services.
// Run: node UI/pricing-check.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  children = [];
  events = {};
  dataset = {};
  disabled = false;
  hidden = false;
  textContent = '';
  append(...children) { this.children.push(...children); }
  setAttribute() {}
  addEventListener(name, callback) { this.events[name] = callback; }
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };
const script = fs.readFileSync(`${__dirname}/pricing.js`, 'utf8');
const TIERS = [{ id: 'tier1', priceId: 'wfp_tier1', name: 'Tier 1', price: '€9.00', features: [] },
  { id: 'creator', priceId: 'wfp_creator', name: 'Creator', price: '€25.00', features: [], badge: 'Most popular' },
  { id: 'studio', priceId: 'wfp_studio', name: 'Studio', price: '€99.00', features: [] }];

/** One page load. `plan`: the account's active plan price id, or null; `user`: the signed-in account, or null. */
function page({ user = { id: 'user-1', email: 'a@b.c' }, plan = null, search = '', confirmAnswer = true, packChoice = 'go' } = {}) {
  const grid = new Element(), status = new Element(), location = { href: '', search };
  const requests = [], forms = [];
  const state = { user, plan, packChoice };
  const db = {
    auth: { getSession: async () => ({ data: { session: state.user ? { user: state.user, access_token: 'token' } : null } }) },
    rpc: async (name) => (name === 'my_plan' ? { data: [{ tier: state.plan ? state.plan.replace('wfp_', '') : 'free' }], error: null } : { data: null, error: new Error(name) }),
  };
  const document = {
    documentElement: { dataset: {} },
    getElementById: (id) => (id === 'tiers' ? grid : status),
    body: { append: (node) => { if (node.tagName === 'dialog') state.dialog = node; else forms.push(node); } },
    createElement: (tag) => {
      const node = new Element();
      node.tagName = tag;
      if (tag === 'form') node.submit = () => { node.submitted = true; };
      if (tag === 'dialog') {
        node.showModal = () => queueMicrotask(() => { node.returnValue = state.packChoice; node.events.close(); });
        node.remove = () => {};
        node.extra = Object.assign(new Element(), { checked: true });
        node.total = new Element();
        node.querySelector = (selector) => selector === '[name=pack]' ? node.extra : node.total;
      }
      return node;
    },
  };
  const fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return { ok: true, json: async () => ({ url: 'https://secure.wayforpay.com/pay', fields: { orderReference: 'relio-plan-x', 'productName[]': ['A', 'B'] } }) };
  };
  vm.runInNewContext(script, {
    window: { PRISM_BILLING_ENABLED: true, PRISM_TIERS: TIERS, PRISM_PACK: { minutes: 100, price: '€5.00' }, PRISM_LIVE_PACK: { hours: 10, price: '€3.00' }, prismDb: db },
    document, location, console, setTimeout, URLSearchParams, queueMicrotask, fetch, confirm: () => confirmAnswer,
    history: { replaceState: (_, __, url) => { state.replaced = url; } },
  });
  const button = (name) => grid.children.find((card) => card.children[0].children[0].textContent === name).children.at(-1);
  return { grid, status, location, requests, forms, state, button };
}

(async () => {
  // Prices are in the page at once, with no payment service needed to show them.
  {
    const p = page();
    await settle();
    assert.equal(p.grid.children.length, 3);
    assert.equal(p.grid.children[1].children[2].textContent, '€25.00');
    assert.equal(p.button('Creator').textContent, 'Subscribe');
    assert.equal(p.button('Creator').disabled, false);
  }

  // Subscribing: the server prices and signs the order; the page only posts the signed fields to WayForPay.
  {
    const p = page();
    await settle();
    p.button('Creator').events.click();
    await settle();
    assert.deepEqual(p.requests.map((r) => [r.url, r.body]), [['/api/pay?action=checkout', { kind: 'plan', tier: 'creator', withPack: true }]]);
    assert.match(p.state.dialog.total.textContent, /€30.00/);
    p.state.dialog.extra.checked = false;
    p.state.dialog.extra.events.change();
    assert.match(p.state.dialog.total.textContent, /€25.00/);
    const form = p.forms[0];
    assert.equal(form.action, 'https://secure.wayforpay.com/pay');
    assert.equal(form.method, 'POST');
    assert.ok(form.submitted);
    assert.deepEqual(form.children.map((input) => [input.name, input.value]), [['orderReference', 'relio-plan-x'], ['productName[]', 'A'], ['productName[]', 'B']], 'list fields are sent once per item');
  }

  // Closing the add-on box doesn't start a payment.
  {
    const p = page({ packChoice: 'cancel' });
    await settle();
    p.button('Tier 1').events.click();
    await settle();
    assert.equal(p.requests.length, 0);
  }

  // Signed out: to sign-in, then back.
  {
    const p = page({ user: null });
    await settle();
    assert.equal(p.button('Studio').textContent, 'Sign in to subscribe');
    p.button('Studio').events.click();
    await settle();
    assert.equal(p.location.href, '/login?next=%2Fpricing%3Fplan%3Dstudio');
    assert.equal(p.requests.length, 0);
  }

  // A subscriber: their plan says so, lower plans are off, a higher one is an upgrade paid in full after a confirmation.
  {
    const p = page({ plan: 'wfp_creator' });
    await settle();
    assert.equal(p.button('Creator').textContent, 'Your plan');
    assert.equal(p.button('Creator').disabled, true);
    assert.equal(p.button('Tier 1').disabled, true);
    assert.equal(p.button('Studio').textContent, 'Switch to this plan');
    p.button('Studio').events.click();
    await settle();
    assert.deepEqual(p.requests[0].body, { kind: 'plan', tier: 'studio' });
    const declined = page({ plan: 'wfp_creator', confirmAnswer: false });
    await settle();
    declined.button('Studio').events.click();
    await settle();
    assert.equal(declined.requests.length, 0, 'no payment without the confirmation');
  }

  // A plan from before WayForPay (the server still names its tier): shown as the account's plan, nothing lower to buy.
  {
    const p = page({ plan: 'wfp_studio' });
    await settle();
    assert.equal(p.button('Studio').textContent, 'Your plan');
    assert.equal(p.button('Tier 1').disabled, true);
    assert.equal(p.button('Creator').disabled, true);
  }

  // A pack straight from the app (/pricing?pack=live).
  {
    const p = page({ search: '?pack=live' });
    await settle();
    assert.deepEqual(p.requests[0].body, { kind: 'live' });
    assert.equal(p.state.replaced, '/pricing', 'Back from WayForPay does not start the purchase again');
  }

  // Billing switched off: no cards, no payments.
  {
    const grid = new Element(), status = new Element();
    vm.runInNewContext(script, { window: { PRISM_TIERS: TIERS }, document: { getElementById: (id) => (id === 'tiers' ? grid : status), createElement: () => new Element() }, location: {}, console });
    assert.equal(grid.children.length, 0);
    assert.match(status.textContent, /not available yet/);
  }
  console.log('pricing-check: prices in the page, signed WayForPay form, add-on box, sign-in, upgrades only, packs, billing off');
})().catch((error) => { console.error(error); process.exitCode = 1; });
