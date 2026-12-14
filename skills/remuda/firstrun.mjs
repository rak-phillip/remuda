// Rancher's first-run setup, done through the API instead of the setup page.
//
// A new Rancher sends its first login to /dashboard/auth/setup, which will not
// continue until someone ticks the EULA box. That stops every agent that drives
// an environment in a browser. This writes the three settings that page writes,
// so the first login goes straight to the home page.

export const SETUP_PATH = '/dashboard/auth/setup';

export class FirstRunError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'FirstRunError';
    this.status = status;
  }
}

/**
 * Whether a failed attempt is worth repeating: the backend is still coming up (no answer, or a 5xx such as
 * `503 API Aggregation not ready`). A 4xx -- a wrong password, a refused write -- will not change by waiting.
 *
 * @param {Error} error - what `completeFirstRun` threw
 * @returns {boolean}
 */
export function worthRetrying(error) {
  return !(error instanceof FirstRunError) || error.status === undefined || error.status >= 500;
}

/**
 * Finish a new environment's first-run setup as the dashboard's setup page does: set `server-url` (only when it is
 * empty), record the EULA agreement in `eula-agreed`, then set `first-login` to false.
 *
 * `first-login` is written last, so a failure part-way through leaves the setup page in place rather than skipping
 * it with the EULA unrecorded. An environment that is already set up is left alone.
 *
 * @param {object} options
 * @param {string} options.url - the environment's origin, e.g. `https://name.shared.ui.rancher.space`
 * @param {string} options.password - the admin bootstrap password
 * @param {typeof fetch} [options.fetch] - for tests
 * @param {Date} [options.now] - when the EULA was agreed to, for tests
 * @returns {Promise<{ alreadyDone: boolean, serverUrlSet: boolean, warning?: string }>}
 */
export async function completeFirstRun({
  url, password, fetch = globalThis.fetch, now = new Date(),
}) {
  const call = async(method, path, { token, body } = {}) => {
    const res = await fetch(`${ url }${ path }`, {
      method,
      headers: {
        Accept:         'application/json',
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${ token }` } : {}),
      },
      body:   body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new FirstRunError(`${ method } ${ path } answered ${ res.status }`, res.status);
    }

    // Logout answers 200 with no body
    const text = await res.text();

    return text ? JSON.parse(text) : null;
  };

  const login = await call('POST', '/v3-public/localProviders/local?action=login', {
    body: {
      username: 'admin', password, description: 'remuda first-run setup', responseType: 'json',
    },
  });
  const token = login?.token;

  if (!token) {
    throw new FirstRunError('the login answered without a token');
  }

  let result;

  try {
    const firstLogin = await call('GET', '/v3/settings/first-login', { token });

    if (firstLogin?.value === 'false') {
      result = { alreadyDone: true, serverUrlSet: false };
    } else {
      const serverUrl = await call('GET', '/v3/settings/server-url', { token });
      const serverUrlSet = !serverUrl?.value;

      if (serverUrlSet) {
        await call('PUT', '/v3/settings/server-url', { token, body: { value: url } });
      }

      await call('PUT', '/v3/settings/eula-agreed', { token, body: { value: now.toISOString() } });
      await call('PUT', '/v3/settings/first-login', { token, body: { value: 'false' } });

      result = { alreadyDone: false, serverUrlSet };
    }
  } finally {
    // The session token is only needed for these few calls. Rancher refuses to delete the token a request is made
    // with ("Use logout instead"), so log out. If that fails the token expires with the session TTL; say so rather
    // than hide it, but do not fail a setup that has already happened.
    try {
      await call('POST', '/v3/tokens?action=logout', { token });
    } catch (e) {
      if (result) {
        result.warning = `could not log out the setup's session token ${ login.id } (${ e.message }); it expires with the session TTL`;
      }
    }
  }

  return result;
}
