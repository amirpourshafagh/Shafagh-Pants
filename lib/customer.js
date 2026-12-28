import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const normalize = value => String(value || '').replace(/[۰-۹]/g, character => '۰۱۲۳۴۵۶۷۸۹'.indexOf(character)).replace(/[٠-٩]/g, character => '٠١٢٣٤٥٦٧٨٩'.indexOf(character));

export function installCustomer(db, { json, body }) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_codes (phone TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL, sent_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_sessions (token_hash TEXT PRIMARY KEY, phone TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_profiles (phone TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, postal TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);`);
  const cookie = value => `customer_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value ? 2592000 : 0}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
  function session(req) {
    const match = (req.headers.cookie || '').match(/(?:^|;\s*)customer_session=([a-f0-9]{64})(?:;|$)/);
    if (!match) return null;
    return db.prepare('SELECT phone FROM customer_sessions WHERE token_hash=? AND expires>?').get(digest(match[1]), Date.now()) || null;
  }
  function limit(key, max, period) {
    const now = Date.now();
    db.prepare('INSERT INTO customer_rate_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires<=? THEN 1 ELSE count+1 END, expires=CASE WHEN expires<=? THEN ? ELSE expires END').run(key, now + period, now, now, now + period);
    return db.prepare('SELECT count FROM customer_rate_limits WHERE key=?').get(key).count <= max;
  }
  async function handler(req, res, url) {
    if (!url.pathname.startsWith('/api/customer/')) return false;
    if (req.method === 'GET' && url.pathname === '/api/customer/session') { const current=session(req); json(res, 200, current ? { ...current, profile: db.prepare('SELECT name,address,postal FROM customer_profiles WHERE phone=?').get(current.phone) || null } : {}); return true; }
    if (req.method !== 'POST') { json(res, 405, { error: 'درخواست مجاز نیست.' }); return true; }
    if (!req.headers.origin || new URL(req.headers.origin).host !== req.headers.host) { json(res, 403, { error: 'درخواست مجاز نیست.' }); return true; }
    if (url.pathname === '/api/customer/logout') {
      const match = (req.headers.cookie || '').match(/(?:^|;\s*)customer_session=([a-f0-9]{64})(?:;|$)/);
      if (match) db.prepare('DELETE FROM customer_sessions WHERE token_hash=?').run(digest(match[1]));
      res.setHeader('Set-Cookie', cookie('')); json(res, 200, { ok: true }); return true;
    }
    if (url.pathname === '/api/customer/profile') {
      const current=session(req); if (!current) { json(res,401,{error:'ابتدا شماره موبایل خود را تأیید کنید.'}); return true; }
      const data=await body(req), name=String(data.name||'').trim(), address=String(data.address||'').trim(), postal=normalize(data.postal).trim();
      if (name.length<3 || name.length>100 || address.length<10 || address.length>1000 || !/^\d{10}$/.test(postal)) { json(res,400,{error:'نام، آدرس کامل و کد پستی ۱۰ رقمی را درست وارد کنید.'}); return true; }
      db.prepare('INSERT INTO customer_profiles VALUES(?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name,address=excluded.address,postal=excluded.postal').run(current.phone,name,address,postal);
      json(res,200,{ok:true}); return true;
    }
    if (!['/api/customer/send-code', '/api/customer/verify'].includes(url.pathname)) { json(res, 404, { error: 'مسیر پیدا نشد.' }); return true; }
    const data = await body(req); const phone = normalize(data.phone).trim();
    if (!/^09\d{9}$/.test(phone)) { json(res, 400, { error: 'شماره موبایل معتبر نیست.' }); return true; }
    const ip = req.socket.remoteAddress || 'unknown';
    if (url.pathname === '/api/customer/send-code') {
      if (!process.env.SMSIR_API_KEY) { json(res, 503, { error: 'ارسال پیامک فعال نیست. لطفاً بعداً تلاش کنید.' }); return true; }
      if (!limit('send-ip:' + ip, 20, 3600000) || !limit('send-phone:' + phone, 5, 3600000)) { json(res, 429, { error: 'تعداد درخواست‌ها زیاد است. بعداً تلاش کنید.' }); return true; }
      const existing = db.prepare('SELECT sent_at FROM customer_codes WHERE phone=?').get(phone);
      if (existing && existing.sent_at > Date.now() - 60000) { json(res, 429, { error: 'برای ارسال مجدد یک دقیقه صبر کنید.' }); return true; }
      const code = String(randomInt(100000, 1000000)); const now = Date.now();
      db.prepare('INSERT INTO customer_codes VALUES(?,?,?,?,?) ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash,expires=excluded.expires,attempts=0,sent_at=excluded.sent_at').run(phone, digest(phone + ':' + code), now + 120000, 0, now);
      try {
        const response = await fetch('https://api.sms.ir/v1/send/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.SMSIR_API_KEY }, body: JSON.stringify({ mobile: phone, templateId: 358089, parameters: [{ name: 'CODE', value: code }] }), signal: AbortSignal.timeout(10000) });
        const result = await response.json(); if (!response.ok || result.status !== 1) throw Error('SMS delivery failed');
      } catch { db.prepare('DELETE FROM customer_codes WHERE phone=? AND code_hash=?').run(phone, digest(phone + ':' + code)); json(res, 503, { error: 'ارسال پیامک انجام نشد. بعداً تلاش کنید.' }); return true; }
      json(res, 200, { ok: true }); return true;
    }
    if (!limit('verify-ip:' + ip, 50, 3600000) || !limit('verify-phone:' + phone, 20, 3600000)) { json(res, 429, { error: 'تعداد تلاش‌ها زیاد است. بعداً تلاش کنید.' }); return true; }
    const code = normalize(data.code).trim(); const record = db.prepare('SELECT * FROM customer_codes WHERE phone=?').get(phone);
    if (!record || record.expires <= Date.now() || record.attempts >= 5 || !/^\d{6}$/.test(code)) { json(res, 400, { error: 'کد نامعتبر یا منقضی شده است.' }); return true; }
    db.prepare('UPDATE customer_codes SET attempts=attempts+1 WHERE phone=?').run(phone);
    if (!timingSafeEqual(Buffer.from(record.code_hash, 'hex'), Buffer.from(digest(phone + ':' + code), 'hex'))) { json(res, 400, { error: 'کد نامعتبر یا منقضی شده است.' }); return true; }
    db.prepare('DELETE FROM customer_codes WHERE phone=?').run(phone);
    const value = randomBytes(32).toString('hex'); db.prepare('INSERT INTO customer_sessions VALUES(?,?,?)').run(digest(value), phone, Date.now() + 2592000000);
    res.setHeader('Set-Cookie', cookie(value)); json(res, 200, { phone }); return true;
  }
  return { handler, session };
}
