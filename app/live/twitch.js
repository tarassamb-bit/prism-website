// Twitch and Kick links, and HLS playlists: shared by the Live screen (channel links) and the watcher server (recording).
// shortcut: uses Twitch's own web client id and unofficial playback API; Twitch can change or block it at any time.
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const LOGIN = /^[a-z0-9_]{3,25}$/;

/** The channel name from "twitch.tv/name", "https://www.twitch.tv/name/..." or just "name"; null when it isn't one. */
export function parseLogin(text) {
  const channel = parseChannel(text);
  return channel?.platform === 'twitch' ? channel.login : null;
}

// Channel names each site allows; Kick's may have hyphens.
export const PLATFORMS = {
  twitch: { host: /^(www\.|m\.)?twitch\.tv$/i, name: /^[a-z0-9_]{3,25}$/, prefix: 'twitch.tv/', skip: ['videos', 'directory', 'settings', 'p', 'search'] },
  kick: { host: /^(www\.)?kick\.com$/i, name: /^[a-z0-9_-]{2,25}$/, prefix: 'kick.com/', skip: ['browse', 'categories', 'search', 'following', 'video', 'popout'] },
};

/** { platform, login } from a Twitch or Kick link, or a bare name on the given platform (Twitch by default); null otherwise. */
export function parseChannel(text, platform = 'twitch') {
  const value = String(text || '').trim();
  if (PLATFORMS[platform]?.name.test(value.toLowerCase()) && !PLATFORMS[platform].skip.includes(value.toLowerCase())) return { platform, login: value.toLowerCase() };
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`); } catch { return null; }
  const [found, rules] = Object.entries(PLATFORMS).find(([, r]) => r.host.test(url.hostname)) ?? [];
  if (!found) return null;
  const name = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  return rules.name.test(name) && !rules.skip.includes(name) ? { platform: found, login: name } : null;
}

function mediaUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch { return null; }
}

/** Resolve relative variant paths against the final URL after redirects. */
export function parseMaster(text, base) {
  const variants = [];
  let info = null;
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (line.startsWith('#EXT-X-STREAM-INF:')) info = line;
    if (!info || !line || line.startsWith('#')) continue;
    const url = mediaUrl(line, base);
    const height = Number(info.match(/RESOLUTION=\d+x(\d+)/)?.[1] ?? 0);
    if (url) variants.push({ url, height, fps: Number(info.match(/FRAME-RATE=([\d.]+)/)?.[1] ?? 30), bandwidth: Number(info.match(/BANDWIDTH=(\d+)/)?.[1] ?? 0) });
    info = null;
  }
  return variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
}

export function pickVariant(variants) {
  const video = variants.filter((v) => v.height > 0);
  return video.find((v) => v.height <= 720) ?? video.at(-1) ?? variants[0] ?? null;
}

/** Preserve sequence and time through ads, missing segments and changes of initialization file. */
export function parseMedia(text, base, platform = 'twitch') {
  const lines = text.split('\n').map((l) => l.trim());
  let sequence = Number(lines.find((l) => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'))?.split(':')[1] ?? 0);
  const pieces = [];
  let at = null, duration = 0, title = '', init = null, gap = false, offset = 0;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const ms = Date.parse(line.slice(25));
      if (Number.isFinite(ms)) at = ms;
    } else if (line.startsWith('#EXT-X-MAP:')) init = mediaUrl(line.match(/URI="([^"]+)"/)?.[1], base);
    else if (line === '#EXT-X-GAP') gap = true;
    else if (line.startsWith('#EXTINF:')) {
      const [d, ...t] = line.slice(8).split(',');
      duration = Number.isFinite(+d) && +d > 0 ? +d : 0;
      title = t.join(',').trim();
    } else if (line && !line.startsWith('#')) {
      const url = mediaUrl(line, base);
      if (url && !gap && duration && (title === 'live' || (platform === 'kick' && !title))) {
        pieces.push({ sequence, url, duration, at, init, offset });
      }
      sequence++;
      offset += duration * 1000;
      if (at !== null) at += duration * 1000;
      gap = false;
      duration = 0;
    }
  }
  return { init, pieces, span: offset, ended: lines.includes('#EXT-X-ENDLIST') };
}

/** Undated playlists often deliver many pieces at once. Anchor to a known piece on refresh, otherwise the live edge. */
export function timePieces(playlist, recorded, now) {
  const { pieces, span } = playlist;
  const anchor = pieces.find((p) => p.at !== null || recorded.has(p.sequence));
  let origin = anchor ? (anchor.at ?? recorded.get(anchor.sequence).at) - anchor.offset : now - span;
  for (const piece of pieces) {
    if (piece.at !== null) origin = piece.at - piece.offset;
    else piece.at = origin + piece.offset;
  }
}

/** Keep the continuous run containing the peak. Joining across an ad or a codec change shifts the highlight. */
export function peakRun(pieces, momentAt) {
  const runs = [];
  for (const p of pieces) {
    const last = runs.at(-1)?.at(-1);
    if (!last || p.init !== last.init || Math.abs(p.at - last.at - last.duration * 1000) > 500) runs.push([]);
    runs.at(-1).push(p);
  }
  return runs.find((run) => run[0].at <= momentAt && run.at(-1).at + run.at(-1).duration * 1000 >= momentAt) ?? [];
}

/** Recent contiguous video at the time the viewer asked, allowing for stream delivery delay. */
export function replayRun(pieces, requestedAt) {
  const available = pieces.filter((p) => p.at < requestedAt);
  const last = available.at(-1);
  if (!last) return null;
  const end = Math.min(requestedAt, last.at + last.duration * 1000);
  if (requestedAt - end > 30_000) return null;
  const run = peakRun(available.filter((p) => p.at + p.duration * 1000 > end - 30_000), end - 1);
  if (!run.length || end - run[0].at < 10_000) return null;
  return { run, end };
}

/** A manual clip waits until the recording reaches the click: after Twitch's preroll ad the recorder runs ~20 s
 * behind live (measured 2026-12-13). After 45 s it takes what there is, and replayRun refuses footage that is too old. */
export function replayReady(pieces, requestedAt, now) {
  const newest = pieces.reduce((max, p) => Math.max(max, p.at + p.duration * 1000), -Infinity);
  return newest >= requestedAt || (pieces.length > 0 && now - requestedAt >= 45_000);
}
