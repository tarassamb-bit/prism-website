import { regionInterval } from './engine/models.js';
import { autoCount, maxShorts } from './engine/shortmaker.js';

export const autoSettings = () => ({
  count: 0, duration: 0, region: 'entireVideo', customStart: 0, focus: '', language: 'auto', style: 'auto', videoType: 'auto',
});

// Both the picker and its summary use seconds from the same interval the engine will analyze.
export function clipRange(c) {
  const { start, end } = regionInterval(c.region, c.media.duration, c.customStart * 60, c.customEnd * 60);
  const max = maxShorts(end - start);
  const count = Math.min(max, c.count);
  return { start, end, max, count, target: count || autoCount(end - start) };
}

// The first reservation stays on the video after an interrupted run. Only completed runs incur a re-analysis charge.
// This is a read-only estimate. The gateway still checks and reserves minutes under the account lock.
export async function quoteAnalysis(db, account, key, seconds) {
  const quote = await db.rpc('my_analysis_quote', { p_video: key, p_minutes: seconds / 60 });
  if (quote.error?.code !== 'PGRST202') {
    const { runs, cost, remaining, capped } = quote.data?.[0] ?? {};
    if (quote.error || !Number.isInteger(runs) || runs < 0 || !Number.isFinite(cost) || cost < 0 ||
        !Number.isFinite(remaining) || remaining < 0 || typeof capped !== 'boolean') throw new Error('Usage unavailable');
    return { key, runs, cost, left: remaining, capped };
  }
  // During rollout only, PostgREST may not yet see the new function. Other errors must fail closed.
  const [history, usage, plan, reserved] = await Promise.all([
    db.rpc('my_reanalysis', { p_video: key }), db.rpc('my_usage'), db.rpc('my_plan'),
    db.from('usage_videos').select('video').eq('user_id', account).eq('video', key).limit(1),
  ]);
  const { runs, charge } = history.data?.[0] ?? {};
  const { allowance, used } = usage.data?.[0] ?? {};
  const { tier, upload_minutes } = plan.data?.[0] ?? {};
  if (history.error || usage.error || plan.error || reserved.error || !Array.isArray(reserved.data) ||
      !Number.isInteger(runs) || runs < 0 || !Number.isFinite(charge) || charge < 0 ||
      !Number.isFinite(allowance) || !Number.isFinite(used) || !['free', 'tier1', 'creator', 'studio'].includes(tier)) {
    throw new Error('Usage unavailable');
  }
  const cap = tier === 'free' ? (upload_minutes ?? 20) : Infinity;
  if (tier === 'free' && !(Number.isFinite(cap) && cap > 0)) throw new Error('Usage unavailable');
  const cost = runs ? charge : reserved.data.length ? 0 : Math.min(seconds / 60, cap);
  return { key, runs, cost, left: Math.max(0, allowance - used), capped: !runs && cost > 0 && seconds / 60 > cap };
}

export function minuteLabel(minutes, uk = false) {
  // Fractional minutes are shown as minutes and seconds so a 3:30 source never looks like a 3 min charge.
  const seconds = Math.round(minutes * 60);
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return (uk ? m + ' хв' : m + ' min') + (s ? (uk ? ' ' + s + ' с' : ' ' + s + ' s') : '');
}
