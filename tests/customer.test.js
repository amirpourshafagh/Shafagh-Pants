import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installCustomer } from '../lib/customer.js';

test('SMS verification creates a session and rejects incorrect codes', async () => {
  const db = new DatabaseSync(':memory:');
  const oldFetch = globalThis.fetch, oldKey = process.env.SMSIR_API_KEY;
  let sent;
  process.env.SMSIR_API_KEY = 'test-key';
  globalThis.fetch = async (url, options) => { sent = { url, headers: options.headers, ...JSON.parse(options.body) }; return { ok: true, json: async () => ({ status: 1 }) }; };
  try {
    const customer = installCustomer(db, { json: (response, status, data) => { response.status = status; response.data = data; }, body: async request => request.data });
    const request = data => ({ method: 'POST', headers: { origin: 'https://example.com', host: 'example.com' }, socket: { remoteAddress: '127.0.0.1' }, data });
    const response = () => ({ setHeader(name, value) { this[name] = value; } });
    let result = response();
    await customer.handler(request({ phone: '۰۹۱۲۳۴۵۶۷۸۹' }), result, { pathname: '/api/customer/send-code' });
    assert.equal(result.status, 200); assert.equal(sent.templateId, 358089); assert.equal(sent.parameters[0].name, 'CODE');
    result = response(); await customer.handler(request({ phone: sent.mobile, code: 'wrong' }), result, { pathname: '/api/customer/verify' }); assert.equal(result.status, 400);
    result = response(); await customer.handler(request({ phone: sent.mobile, code: sent.parameters[0].value }), result, { pathname: '/api/customer/verify' });
    assert.equal(result.status, 200); assert.equal(result.data.phone, '09123456789');
    assert.equal(customer.session({ headers: { cookie: result['Set-Cookie'].split(';')[0] } }).phone, '09123456789');
    result = response(); await customer.handler(request({ phone: sent.mobile, code: sent.parameters[0].value }), result, { pathname: '/api/customer/verify' }); assert.equal(result.status, 400);
  } finally { globalThis.fetch = oldFetch; if (oldKey === undefined) delete process.env.SMSIR_API_KEY; else process.env.SMSIR_API_KEY = oldKey; db.close(); }
});
