// The paid plans, charged in euros through WayForPay. What a purchase costs is decided on the server (api/_wayforpay.js):
// these prices are only shown, so keep them equal to its PLANS and PACKS.
window.PRISM_BILLING_ENABLED = true;
/**
 * @typedef {Object} Tier
 * @property {string} id       the plan's key on the server: tier1, creator or studio
 * @property {string} name
 * @property {string} description
 * @property {string[]} features
 * @property {string} priceId  what the subscriptions table stores for this plan (wfp_<id>)
 * @property {string} [badge]
 * @property {string} price    the monthly price as charged
 */

// One-time packs for the month they're bought: video minutes (also offered before a plan's checkout) and Live hours.
window.PRISM_PACK = { minutes: 100, price: '€5.00' };
window.PRISM_LIVE_PACK = { hours: 10, price: '€3.00' };

// What an account without a paid plan gets; shown in Settings › Plan.
window.PRISM_FREE = { name: 'Free', features: ['20 minutes of video a month', '720p exports with watermark', 'Live clipping: 1 channel, 1 hour a month', 'Recordings up to 1 hour', '3 live Shorts a day'] };

/** @type {Tier[]} */
window.PRISM_TIERS = [
  {
    id: 'tier1',
    priceId: 'wfp_tier1',
    name: 'Tier 1',
    price: '€9.00',
    description: 'Start making Shorts every month.',
    features: ['150 minutes of video a month', '4K exports, no watermark', 'Live clipping: 1 channel, 25 hours a month', 'Recordings up to 4 hours', '30 live Shorts a day'],
  },
  {
    id: 'creator',
    priceId: 'wfp_creator',
    name: 'Creator',
    price: '€25.00',
    description: 'For creators publishing every week.',
    features: ['450 minutes of video a month', '4K exports, no watermark', 'Live clipping: 2 channels at once, 100 hours a month', 'Recordings up to 24 hours', '100 live Shorts a day'],
    badge: 'Most popular',
  },
  {
    id: 'studio',
    priceId: 'wfp_studio',
    name: 'Studio',
    price: '€99.00',
    description: 'For teams and channels at full speed.',
    features: ['2,000 minutes of video a month', '4K exports, no watermark', 'Live clipping: 5 channels at once, 400 hours a month', 'Recordings up to 48 hours', '300 live Shorts a day'],
  },
];
