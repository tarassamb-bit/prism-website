// Vercel Web Analytics and Speed Insights setup, loaded on every page before their scripts.
// Only the live site is measured: not localhost, not preview deployments, not a browser opted out with ?notrack
// (visit any page once with ?notrack to stop counting your own visits; ?track turns it back on).
// Project addresses carry the project's title, so they're grouped by page type before they're sent.
(() => {
  const LIVE = ['relioclips.com', 'www.relioclips.com'];
  const flags = location.search + location.hash;
  try {
    if (/[?&#]notrack\b/.test(flags)) localStorage.setItem('prism-no-analytics', '1');
    if (/[?&#]track\b/.test(flags)) localStorage.removeItem('prism-no-analytics');
  } catch { /* private window: the choice can't be kept */ }
  let optedOut = false;
  try { optedOut = localStorage.getItem('prism-no-analytics') === '1'; } catch { /* counted */ }
  const measured = LIVE.includes(location.hostname) && !optedOut;

  const queue = (name) => { window[name] = window[name] || function () { (window[`${name}q`] = window[`${name}q`] || []).push(arguments); }; };
  queue('va');
  queue('si');

  const grouped = (url) => url.split(/[?#]/, 1)[0]
    .replace(/\/app\/project\/[^/?#]+\/short-\d+/, '/app/project/[project]/short/[n]')
    .replace(/\/app\/project\/[^/?#]+/, '/app/project/[project]')
    .replace(/\/app\/folder\/[^/?#]+/, '/app/folder/[folder]')
    .replace(/\/app\/live\/(?!new\/?$).+/, '/app/live/[channel]');
  const beforeSend = (event) => (measured ? { ...event, url: grouped(event.url) } : null);
  window.va('beforeSend', beforeSend);
  window.si('beforeSend', beforeSend);

  // The database claims each first once per account, even across tabs or devices.
  const milestones = new Map([
    ['analysis_started', ['first_analysis_started', 'video']],
    ['live_started', ['first_analysis_started', 'live']],
    ['clip_exported', ['first_export', 'video']],
    ['live_downloaded', ['first_export', 'live']],
  ]);
  // Avoid a separate "first export" RPC for every Short in a batch. Forget local successes on account changes.
  let claimed = new Set();
  if (measured && location.pathname.startsWith('/app')) {
    let account;
    window.prismDb?.auth?.onAuthStateChange?.((_, session) => {
      if (account !== session?.user?.id) claimed = new Set();
      account = session?.user?.id;
    });
  }
  /** A product event: logged to Supabase's analytics_events table (readable only by the server) and sent to Vercel, whose
   *  Events tab needs the Pro plan. `data` holds only counts and buckets, never titles or anything a person wrote. */
  window.prismTrack = (name, data) => {
    if (!measured) return;
    window.va('event', { name, ...(data ? { data } : {}) });
    window.prismDb?.from('analytics_events').insert({ name, data: data ?? {} }).then(() => {}, () => {});
    const milestone = milestones.get(name);
    if (milestone && window.prismDb) {
      const [first, workflow] = milestone;
      const current = claimed;
      if (current.has(first)) return;
      current.add(first);
      window.prismDb.rpc('record_first_milestone', { p_name: first, p_workflow: workflow }).then(({ data, error }) => {
        if (error || typeof data !== 'boolean') current.delete(first);
        else if (data) window.va('event', { name: first, data: { workflow } });
      }, () => current.delete(first));
    }
  };
  let engaged = false;
  window.prismDemoEngaged = () => {
    if (engaged) return;
    engaged = true;
    window.prismTrack('demo_engaged');
  };
})();
