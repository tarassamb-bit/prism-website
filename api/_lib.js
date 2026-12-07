// Shared server code for the api/ functions. Vercel never turns files starting with "_" into endpoints.
const SUPABASE_URL = 'https://isdplhahgggundbohmlr.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_ATTcp2-mrca0swMStHHdYQ_Le851b8l';
const ACTIVE = ['active', 'trialing', 'past_due', 'paused'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Plain Node responses, so the functions work with or without Vercel's request helpers.
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(JSON.stringify(body));
}

function fail(res, error) {
  if (error instanceof HttpError) return send(res, error.status, { error: error.message });
  console.error(error);
  send(res, 500, { error: 'Something went wrong. Please try again.' });
}

// The details go to the server log only: a visitor shouldn't learn which secrets or services the server uses.
function misconfigured(detail, status = 500) {
  console.error(`Server misconfiguration: ${detail}`);
  return new HttpError(status, 'The server is not set up correctly. Please try again later.');
}

function requireEnv(...names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) throw misconfigured(`missing environment variables: ${missing.join(', ')}.`);
}

// Every outside call gets a timeout, so a slow service fails with a clear error instead of hanging the function.
async function call(service, url, init = {}) {
  let response;
  let text;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
    text = await response.text();
  } catch (error) {
    throw new HttpError(502, `${service} didn’t respond. Please try again.`);
  }
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch {}
  return { response, body, text };
}

// The service role bypasses row level security: only ever filter by IDs the server has verified.
function supabase(path, init = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return call('Supabase', `${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      // Legacy service_role keys are JWTs and go in Authorization too; sb_secret_ keys must not.
      ...(key.startsWith('eyJ') && { Authorization: `Bearer ${key}` }),
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
}

// The caller's Supabase session decides whose data a request may touch.
async function getUser(req) {
  const ask = () => call('Supabase', `${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: req.headers.authorization || '' },
  });
  // One retry: a single dropped connection shouldn't fail the whole request.
  const { response, body } = await ask().catch(ask);
  if (!response.ok || !UUID.test(body?.id || '')) throw new HttpError(401, 'Your session expired. Sign in again.');
  return body;
}

module.exports = { ACTIVE, HttpError, send, fail, misconfigured, requireEnv, supabase, getUser };
