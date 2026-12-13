// Adapted from PeakCut's live clipper (MIT, github.com/haziqahmedqasmi/PeakCut).
// Compare recent activity with the previous three minutes, leaving a gap before the reaction.
const BASE = 180, SKIP = 10, COOLDOWN = 120, WARMUP = 60;

export class Detector {
  constructor() { this.level = []; this.chat = []; this.lastMoment = -Infinity; }

  loudness(second, db) { this.level[second] = 10 ** (db / 20); }
  message(second) { this.chat[second] = (this.chat[second] ?? 0) + 1; }

  check(now) {
    if (now < WARMUP || now - this.lastMoment < COOLDOWN) return null;
    const before = Math.max(0, now - BASE);
    const average = (samples) => samples.reduce((sum, v) => sum + v, 0) / Math.max(1, samples.length);
    const history = this.level.slice(before, now - SKIP).filter(Number.isFinite);
    const recent = this.level.slice(now - 6, now).filter(Number.isFinite);
    const base = average(history);
    // Don't spend a clip on an isolated click, near-silence or an incomplete buffer.
    const sustained = history.length >= 20 && base >= 0.001 && recent.filter((v) => v > base * 1.5).length >= 2;
    const gain = sustained ? average(recent) / base : 0;
    const rate = (from, to) => this.chat.slice(from, to).reduce((sum, n) => sum + n, 0) / (to - from);
    const usual = rate(before, now - SKIP), chat = rate(now - 8, now);
    // A smaller reaction backed by both signals matters even on channels with quieter chat.
    const together = gain >= 1.65 && chat >= Math.max(0.75, usual * 1.75);
    const loud = gain >= 2.2 || together;
    const busy = chat >= Math.max(1.5, usual * 2.2) || together;
    if (!loud && !busy) return null;
    const why = [];
    if (loud) why.push(`${Math.round((gain - 1) * 100)}% louder`);
    if (busy) why.push(`chat ${usual > 0 ? `${(chat / usual).toFixed(1)}×` : 'burst'}`);
    // Use the peak second for the frame and cut, not the end of the downloaded segment.
    const samples = loud ? this.level : this.chat;
    let peak = now - 1;
    for (let t = now - (loud ? 6 : 8); t < now; t++) if ((samples[t] ?? 0) > (samples[peak] ?? 0)) peak = t;
    this.lastMoment = now;
    return { at: peak + 0.5, why: why.join(' · ') };
  }
}
