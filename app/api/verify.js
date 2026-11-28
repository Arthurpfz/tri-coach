// Telegram Mini App auth: initData must be signed by our bot, for Arthur, and recent.
// Key = HMAC_SHA256("WebAppData", bot_token), stored root-only in /opt/workbench/coach-app.key.
const crypto = require('crypto');
const [key, page = '', history = '[]'] = String($('Read Key And Page').first().json.stdout || '').split('\n---8<---\n');
const initData = String(($('Webhook').first().json.body || {}).initData || '');
const ATHLETE_TG_ID = 1865798034;
const MAX_AGE_SEC = 6 * 3600;

let why = 'missing initData';
try {
  // The Code node sandbox has no URLSearchParams: parse the query string by hand
  const dec = s => decodeURIComponent(s.replace(/\+/g, ' '));
  const p = Object.fromEntries(initData.split('&').filter(Boolean).map(kv => kv.split('=')).map(([k, ...v]) => [dec(k), dec(v.join('='))]));
  const hash = p.hash || '';
  delete p.hash;
  const check = Object.keys(p).sort().map(k => k + '=' + p[k]).join('\n');
  const calc = crypto.createHmac('sha256', Buffer.from(key.trim(), 'hex')).update(check).digest();
  const age = Date.now() / 1000 - Number(p.auth_date);
  if (!/^[0-9a-f]{64}$/.test(hash) || !crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'))) why = 'bad signature';
  else if (JSON.parse(p.user || '{}').id !== ATHLETE_TG_ID) why = 'wrong user';
  else if (!(age > -60 && age < MAX_AGE_SEC)) why = 'expired';
  else why = '';
} catch (e) { why = 'invalid initData'; }

return [{ json: { ok: !why, why, page: why ? '' : page, history: why ? '[]' : history } }];
