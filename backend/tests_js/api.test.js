import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { api, setToken, clearToken } from '../app/static/admin/api.js';
import { pollLive } from '../app/static/admin/store.js';

let calls;
beforeEach(() => {
  const data = new Map();
  globalThis.sessionStorage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  };
  calls = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path, token: new Headers(init.headers).get('X-Admin-Token') });
    return new Response('{}', { status: 200 });
  };
});

test('odczyty wysyłają token administratora', async () => {
  setToken('tajny');
  await api('/api/plcs');
  assert.deepEqual(calls, [{ path: '/api/plcs', token: 'tajny' }]);
});

test('token, którego nie da się wysłać w nagłówku, jest nieprawidłowy, a nie brakiem połączenia', async () => {
  await assert.rejects(api('/api/auth/check', { token: 'hasło' }), (err) => err.status === 401);
});

test('odpytywanie na żywo milczy po wylogowaniu', async () => {
  setToken('tajny');
  await pollLive();
  clearToken();
  await pollLive();
  assert.deepEqual(calls.map((c) => c.path), ['/api/live']);
});
