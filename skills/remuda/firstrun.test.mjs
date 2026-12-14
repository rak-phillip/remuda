import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { FirstRunError, completeFirstRun, worthRetrying } from './firstrun.mjs';

const URL_ = 'https://env.example.com';
const NOW = new Date('2026-12-14T21:00:00.000Z');

/**
 * A Rancher that answers the calls first-run setup makes, recording each one. `settings` is its stored values;
 * `fail` maps `METHOD path` to a status to answer with instead.
 */
function fakeRancher({ settings = {}, fail = {} } = {}) {
  const calls = [];
  const stored = { 'first-login': 'true', 'server-url': '', ...settings };

  const fetch = async(url, { method, headers, body }) => {
    const path = url.slice(URL_.length);
    const key = `${ method } ${ path }`;

    calls.push({
      key, auth: headers.Authorization, body: body ? JSON.parse(body) : undefined,
    });

    const answer = (status, json) => ({
      ok: status < 400, status, text: async() => (json === undefined ? '' : JSON.stringify(json)),
    });

    if (fail[key]) {
      return answer(fail[key], {});
    }

    if (key === 'POST /v3-public/localProviders/local?action=login') {
      return answer(201, { token: 'token-abc:secret', id: 'token-abc' });
    }

    const setting = path.match(/^\/v3\/settings\/(.+)$/)?.[1];

    if (setting && method === 'GET') {
      return answer(200, { id: setting, value: stored[setting] });
    }

    if (setting && method === 'PUT') {
      stored[setting] = JSON.parse(body).value;

      return answer(200, { id: setting, value: stored[setting] });
    }

    if (key === 'POST /v3/tokens?action=logout') {
      return answer(200);
    }

    return answer(404, {});
  };

  return { fetch, calls, stored };
}

test('a new environment gets server-url, the EULA agreement, then first-login off, as the setup page does', async() => {
  const rancher = fakeRancher();
  const done = await completeFirstRun({
    url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
  });

  assert.deepStrictEqual(done, { alreadyDone: false, serverUrlSet: true });
  assert.deepStrictEqual(rancher.stored, {
    'first-login': 'false', 'server-url': URL_, 'eula-agreed': NOW.toISOString(),
  });
  assert.deepStrictEqual(rancher.calls.map((c) => c.key), [
    'POST /v3-public/localProviders/local?action=login',
    'GET /v3/settings/first-login',
    'GET /v3/settings/server-url',
    'PUT /v3/settings/server-url',
    'PUT /v3/settings/eula-agreed',
    'PUT /v3/settings/first-login',
    'POST /v3/tokens?action=logout',
  ]);
});

test('it logs in as admin with the bootstrap password and uses the token it gets back', async() => {
  const rancher = fakeRancher();

  await completeFirstRun({
    url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
  });

  assert.deepStrictEqual(rancher.calls[0].body, {
    username: 'admin', password: 'pw', description: 'remuda first-run setup', responseType: 'json',
  });
  assert.ok(rancher.calls.slice(1).every((c) => c.auth === 'Bearer token-abc:secret'));
});

test('a server-url someone already set is kept', async() => {
  const rancher = fakeRancher({ settings: { 'server-url': 'https://chosen.example.com' } });
  const done = await completeFirstRun({
    url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
  });

  assert.equal(done.serverUrlSet, false);
  assert.equal(rancher.stored['server-url'], 'https://chosen.example.com');
  assert.ok(!rancher.calls.some((c) => c.key === 'PUT /v3/settings/server-url'));
});

test('an environment that is already set up is left alone', async() => {
  const rancher = fakeRancher({ settings: { 'first-login': 'false' } });
  const done = await completeFirstRun({
    url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
  });

  assert.deepStrictEqual(done, { alreadyDone: true, serverUrlSet: false });
  assert.ok(!rancher.calls.some((c) => c.key.startsWith('PUT')));
  assert.equal(rancher.calls.at(-1).key, 'POST /v3/tokens?action=logout');
});

test('when recording the EULA fails, first-login stays on so the setup page still asks', async() => {
  const rancher = fakeRancher({ fail: { 'PUT /v3/settings/eula-agreed': 500 } });

  await assert.rejects(
    completeFirstRun({
      url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
    }),
    { name: 'FirstRunError', status: 500 },
  );
  assert.equal(rancher.stored['first-login'], 'true');
  assert.equal(rancher.calls.at(-1).key, 'POST /v3/tokens?action=logout');
});

test('a wrong password fails without writing anything', async() => {
  const rancher = fakeRancher({ fail: { 'POST /v3-public/localProviders/local?action=login': 401 } });

  await assert.rejects(
    completeFirstRun({
      url: URL_, password: 'wrong', fetch: rancher.fetch, now: NOW,
    }),
    { name: 'FirstRunError', status: 401 },
  );
  assert.equal(rancher.calls.length, 1);
});

test('a session that cannot be logged out is a warning, not a failed setup', async() => {
  const rancher = fakeRancher({ fail: { 'POST /v3/tokens?action=logout': 500 } });
  const done = await completeFirstRun({
    url: URL_, password: 'pw', fetch: rancher.fetch, now: NOW,
  });

  assert.equal(done.alreadyDone, false);
  assert.match(done.warning, /token-abc/);
  assert.equal(rancher.stored['first-login'], 'false');
});

for (const [error, retry] of [
  [new FirstRunError('x', 503), true],
  [new FirstRunError('x', 502), true],
  [new TypeError('fetch failed'), true],
  [new FirstRunError('no token'), true],
  [new FirstRunError('x', 401), false],
  [new FirstRunError('x', 422), false],
]) {
  test(`${ error.name } ${ error.status ?? '(no status)' } is ${ retry ? '' : 'not ' }retried`, () => {
    assert.equal(worthRetrying(error), retry);
  });
}
