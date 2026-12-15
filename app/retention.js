// The server's daily job owns expiry. These dates describe when a project becomes eligible for that job.
export const KEEP_DAYS = { free: 1, tier1: 2, creator: 5, studio: 7 };
const DAY = 86_400_000;

export function deadline(project, tier) {
  const edited = Date.parse(project.updated ?? project.created);
  const days = KEEP_DAYS[tier];
  return Number.isFinite(edited) && Number.isInteger(days) ? edited + days * DAY : null;
}

export function remainingText(expires, now, uk = false) {
  if (!Number.isFinite(expires)) return '';
  const ms = expires - now;
  if (ms <= 0) return uk ? 'Очікує видалення' : 'Pending deletion';
  if (ms < 60_000) return uk ? 'До видалення менше хвилини' : 'Expires in less than a minute';
  const minutes = Math.floor(ms / 60_000);
  const d = Math.floor(minutes / 1440), h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  const time = [d && (uk ? d + ' дн.' : d + 'd'), h && (uk ? h + ' год' : h + 'h'),
    m && (uk ? m + ' хв' : m + 'm')].filter(Boolean).join(' ');
  return uk ? `До видалення ${time}` : `Expires in ${time}`;
}
