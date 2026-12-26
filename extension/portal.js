export const localPortal = 'http://localhost:3912';

export function portalOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Enter your full portal URL including https:// or http://.');
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Use HTTPS for your server or HTTP for localhost.');
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use the portal origin without credentials, a path or a query.');
  }
  return url.origin;
}

export function hostAccess(portal) {
  const url = new URL(portal);
  return { origins: [`${url.protocol}//${url.hostname}/*`] };
}

// Only extension pages and the worker have access to the saved key.
export const storageReady = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

export async function request({ portal, key }, path, body) {
  let response;
  try {
    response = await fetch(portalOrigin(portal) + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('Could not reach Relay. Check the server and your connection.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403 && path.startsWith('/api/extension/')) {
      throw new Error('Update the Relay server to enable checkmarks and pairing.', { cause: 'unsupported' });
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('Reconnect Relay with a valid extension key.', { cause: 'setup' });
    }
    throw Object.assign(new Error(data?.error || 'Relay could not complete this request.'), { status: response.status });
  }
  return data;
}
