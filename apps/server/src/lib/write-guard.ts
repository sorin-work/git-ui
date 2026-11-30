import { HttpError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);

type Headers = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    // "null" (a sandboxed frame, a file:// page) or garbage.
    return false;
  }
}

/**
 * Why a request to the JSON API that would change something is refused, or
 * null when it may go ahead. git's own HTTP endpoints (routes/transfer.ts)
 * have their own rules and are not under /api.
 *
 * A browser that has the basic auth credentials sends them with every
 * request to the site, including a form another site submits. So a write
 * must come from the app's own pages: the browser says so in
 * `Sec-Fetch-Site`, or older ones in `Origin`. Clients that send neither
 * (curl, scripts) are not browsers and get through. A body must be JSON,
 * which a page on another site cannot send without a CORS preflight that
 * the server never answers.
 */
export function writeRefusal(
  request: { method: string; url: string; headers: Headers },
  writeAccess: boolean,
): HttpError | null {
  if (SAFE_METHODS.has(request.method) || !request.url.startsWith('/api/')) return null;
  if (!writeAccess) {
    return new HttpError(403, 'Writing is turned off on this server (WRITE_ACCESS)', 'forbidden');
  }

  const site = first(request.headers['sec-fetch-site']);
  const origin = first(request.headers.origin);
  const crossSite =
    site !== undefined
      ? site !== 'same-origin' && site !== 'none'
      : origin !== undefined && !sameHost(origin, first(request.headers.host));
  if (crossSite) {
    return new HttpError(403, 'Changes are only accepted from git-ui itself', 'cross_site');
  }

  if (WITH_BODY.has(request.method)) {
    const type = first(request.headers['content-type'])?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') {
      return new HttpError(415, 'Changes must be sent as JSON', 'unsupported_media_type');
    }
  }
  return null;
}
