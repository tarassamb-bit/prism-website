// Resend's email.delivered webhook, using the Svix raw-body signature.
// https://docs.svix.com/receiving/verifying-payloads/how-manual
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { HttpError, requireEnv, send, supabase } = require('./_lib');

const workflows = new Map([
  ['Open Relio for videos', 'video'],
  ['Open Relio for live streams', 'live'],
]);

async function verifiedBody(req, secret) {
  const id = req.headers['svix-id'], time = req.headers['svix-timestamp'], signatures = req.headers['svix-signature'];
  const reject = () => { throw new HttpError(401, 'Invalid signature'); };
  if (typeof id !== 'string' || !id || typeof time !== 'string' || !/^\d+$/.test(time) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 300 || typeof signatures !== 'string') reject();
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  if (!secret.startsWith('whsec_') || key.length < 16) throw new HttpError(500, 'Invalid configuration');
  // Do not access req.body or reserialize JSON. Whitespace is part of the signed payload.
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > 128 * 1024) throw new HttpError(413, 'Payload too large');
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  const mac = createHmac('sha256', key).update(id + '.' + time + '.').update(raw).digest();
  const valid = signatures.split(' ').some((part) => {
    if (!part.startsWith('v1,')) return false;
    const value = Buffer.from(part.slice(3), 'base64');
    return value.length === mac.length && timingSafeEqual(value, mac);
  });
  if (!valid) reject();
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

module.exports = async function resend(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST required' });
  try {
    requireEnv('RESEND_WEBHOOK_SECRET', 'SUPABASE_SERVICE_ROLE_KEY');
    const event = await verifiedBody(req, process.env.RESEND_WEBHOOK_SECRET);
    const workflow = workflows.get(event?.data?.subject);
    if (event?.type !== 'email.delivered' || !workflow) return send(res, 200, { ok: true });
    const id = event.data.email_id;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return send(res, 400, { error: 'Missing message ID' });
    const digest = createHash('sha256').update(id.toLowerCase()).digest('hex');
    const { response, body } = await supabase('rpc/record_handoff_delivery', {
      method: 'POST', body: JSON.stringify({ p_digest: digest, p_workflow: workflow }),
    });
    // Both first receipt and a duplicate are a success. Retry a failed database write.
    if (!response.ok || typeof body !== 'boolean') return send(res, 502, { error: 'Delivery could not be recorded' });
    return send(res, 200, { ok: true });
  } catch (error) {
    // Never log a webhook payload. It contains the recipient.
    if (error instanceof HttpError) return send(res, error.status, { error: error.message });
    return send(res, 500, { error: 'Webhook processing failed' });
  }
};
module.exports.config = { api: { bodyParser: false } };
