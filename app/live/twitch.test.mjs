// Offline check of the Twitch link and playlist parsing: node UI/app/live/twitch.test.mjs
import assert from 'node:assert/strict';
import { parseLogin, parseChannel, parseMaster, pickVariant, parseMedia } from './twitch.js';

for (const [input, login] of [['https://www.twitch.tv/Some_Streamer', 'some_streamer'], ['twitch.tv/abc123', 'abc123'], ['m.twitch.tv/xqc/clips', 'xqc'],
  ['  ninja  ', 'ninja'], ['https://evil.com/xqc', null], ['https://twitch.tv.evil.com/xqc', null], ['https://www.twitch.tv/directory', null], ['', null], ['a b', null]]) {
  assert.equal(parseLogin(input), login, input);
}

for (const [input, platform, expected] of [['https://kick.com/west-col', undefined, { platform: 'kick', login: 'west-col' }], ['kick.com/xqc/videos', undefined, { platform: 'kick', login: 'xqc' }],
  ['xqc', 'kick', { platform: 'kick', login: 'xqc' }], ['xqc', undefined, { platform: 'twitch', login: 'xqc' }], ['https://kick.com/browse', undefined, null],
  ['https://kick.com.evil.com/x', undefined, null], ['twitch.tv/abc', 'kick', { platform: 'twitch', login: 'abc' }], ['a-b', 'twitch', null]]) {
  assert.deepEqual(parseChannel(input, platform), expected, input);
}

const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=8042999,RESOLUTION=1920x1080,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="1080p60",FRAME-RATE=60.000
https://a/1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3322199,RESOLUTION=1280x720,CODECS="avc1.4D401F,mp4a.40.2",VIDEO="720p60",FRAME-RATE=60.000
https://a/720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1327200,RESOLUTION=852x480,FRAME-RATE=30.000
https://a/480.m3u8`;
const variants = parseMaster(master);
assert.deepEqual(variants.map((v) => v.height), [1080, 720, 480]);
assert.equal(pickVariant(variants).url, 'https://a/720.m3u8');
assert.equal(pickVariant([{ url: 'x', height: 1080 }]).url, 'x');

const media = parseMedia(`#EXTM3U
#EXT-X-MEDIA-SEQUENCE:100
#EXT-X-MAP:URI="https://a/init.mp4"
#EXT-X-PROGRAM-DATE-TIME:2026-11-17T07:35:17.000Z
#EXTINF:2.000,live
https://a/100.mp4
#EXT-X-PROGRAM-DATE-TIME:2026-11-17T07:35:19.000Z
#EXTINF:2.000,Amazon|123
https://a/ad.mp4
#EXTINF:2.000,live
https://a/102.mp4`);
assert.equal(media.init, 'https://a/init.mp4');
assert.deepEqual(media.pieces.map((p) => p.sequence), [100, 102], 'ads skipped, numbering kept');
assert.equal(media.pieces[1].at, Date.parse('2026-11-17T07:35:21.000Z'), 'time carried past the ad');
assert.equal(media.ended, false);
console.log('twitch: ok');

const { timePieces, peakRun } = await import('./twitch.js');
const url = 'https://cdn.example/path/stream.m3u8';
assert.equal(parseMaster('#EXT-X-STREAM-INF:RESOLUTION=1280x720\n../720.m3u8', url)[0].url, 'https://cdn.example/720.m3u8');
assert.equal(pickVariant([{height:1080}, {height:0}]).height, 1080);
const kick = parseMedia(`#EXT-X-MEDIA-SEQUENCE:8
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4,
0.m4s
#EXTINF:4,
1.m4s
#EXTINF:4,ad
2.m4s
#EXT-X-MAP:URI="init2.mp4"
#EXTINF:4,
3.m4s`, url, 'kick');
timePieces(kick, new Map(), 16000);
assert.deepEqual(kick.pieces.map(p => [p.sequence,p.at]), [[8,0],[9,4000],[11,12000]]);
assert.equal(kick.pieces[2].init, 'https://cdn.example/path/init2.mp4');
assert.equal(peakRun(kick.pieces, 4500).length, 2);
assert.equal(peakRun(kick.pieces, 9000).length, 0);
const next = parseMedia('#EXT-X-MEDIA-SEQUENCE:11\n#EXTINF:4,live\n3.m4s\n#EXTINF:4,live\n4.m4s', url);
timePieces(next, new Map([[11,kick.pieces[2]]]), 25000);
assert.equal(next.pieces[1].at, 16000);
assert.equal(parseMedia('#EXTINF:2,\n0.ts', url).pieces.length, 0, 'Twitch needs explicit live label');

const { replayRun } = await import('./twitch.js');
const buffered = Array.from({ length: 20 }, (_, i) => ({ at: 4000 * i, duration: 4 }));
assert.deepEqual(replayRun(buffered, 51000), { run: buffered.slice(5, 13), end: 51000 }, 'discard media after the click');
assert.equal(replayRun(buffered, 90000).end, 80000, 'lagging stream uses the latest buffered frame');
assert.equal(replayRun(buffered, 120000), null, 'stale footage is not a replay');
const { replayReady } = await import('./twitch.js');
assert.equal(replayReady(buffered, 90000, 95000), false, 'wait for the recording to reach the click');
assert.equal(replayReady(buffered, 80000, 81000), true, 'caught up');
assert.equal(replayReady(buffered, 90000, 135000), true, 'stop waiting after 45 s');
assert.equal(replayReady([], 90000, 135000), false, 'nothing recorded yet');
assert.equal(replayRun(buffered.slice(0, 2), 8000), null, 'too little media');
assert.equal(replayRun([...buffered.slice(0, 10), ...buffered.slice(16)], 80000).run.length, 4, 'no replay across a gap');
