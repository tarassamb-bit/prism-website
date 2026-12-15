const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHmac, randomBytes } = require('node:crypto');
const resend = require('./resend');
const key = randomBytes(32);
process.env.RESEND_WEBHOOK_SECRET = 'whsec_' + key.toString('base64');
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-secret';
const data = { subject: 'Open Relio for videos', email_id: '56761188-7520-42d8-8898-ff6fc54ce618', to: ['private@example.org'] };

async function post({ event = { type: 'email.delivered', data }, delay = 0, change, method = 'POST', unsigned = false } = {}) {
  const id = 'msg_test', time = String(Math.floor(Date.now() / 1000) - delay);
  const raw = JSON.stringify(event, null, 2);
  const signature = createHmac('sha256', key).update(id + '.' + time + '.' + raw).digest('base64');
  const req = Readable.from([raw.slice(0, 7), (change ?? ((x) => x))(raw.slice(7))]);
  req.method = method;
  req.headers = unsigned ? {} : { 'svix-id': id, 'svix-timestamp': time, 'svix-signature': 'v1,bad v1,' + signature };
  const res = { setHeader() {}, end(body) { this.body = body; } };
  await resend(req, res);
  assert.doesNotMatch(res.body, /private@|56761188/);
  return res.statusCode;
}

test('rejects stale, tampered and unsigned requests and ignores unrelated mail', async (t) => {
  const fetch = t.mock.method(global, 'fetch', () => { throw Error('Unexpected request'); });
  assert.equal(await post({ method: 'GET' }), 405);
  assert.equal(await post({ unsigned: true }), 401);
  assert.equal(await post({ delay: 301 }), 401);
  assert.equal(await post({ delay: -310 }), 401);
  assert.equal(await post({ change: (raw) => raw + ' ' }), 401);
  assert.equal(await post({ event: { type: 'email.sent', data } }), 200);
  assert.equal(await post({ event: { type: 'email.delivered', data: { ...data, subject: 'Confirm your email for Relio Clips' } } }), 200);
  assert.equal(await post({ event: { type: 'email.delivered', data: { ...data, email_id: '' } } }), 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('counts signed deliveries by workflow with a stable digest only, and requests a retry on database failure', async (t) => {
  const writes = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    assert.match(url, /\/rpc\/record_handoff_delivery$/);
    writes.push(JSON.parse(init.body));
    return writes.length < 4 ? Response.json(writes.length !== 2) : new Response('', { status: 503 });
  });
  assert.equal(await post(), 200);
  assert.equal(await post(), 200);
  assert.equal(await post({ event: { type: 'email.delivered', data: { ...data, subject: 'Open Relio for live streams' } } }), 200);
  assert.equal(await post(), 502);
  assert.deepEqual(writes[1], writes[0]);
  assert.match(writes[0].p_digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(writes[0], { p_digest: writes[0].p_digest, p_workflow: 'video' });
  assert.deepEqual(writes[2], { ...writes[0], p_workflow: 'live' });
});
