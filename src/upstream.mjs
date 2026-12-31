// Bounded HTTP for the adapter: one configured origin, a deadline, a size cap, no
// redirects, and errors that never carry the vendor's response text.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class UpstreamError extends Error {
  /**
   * @param {string} code stable, safe to show
   * @param {object} [detail]
   * @param {boolean} [detail.notSent] true only when a write certainly did not happen
   */
  constructor(code, { notSent = false, retryAfterSeconds } = {}) {
    super(code);
    this.name = 'UpstreamError';
    this.code = code;
    this.notSent = notSent;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createHttpClient({ baseUrl, token, timeoutMs = 3000, maxBytes = 512 * 1024 }) {
  const base = new URL(baseUrl);
  const secure = base.protocol === 'https:' || (base.protocol === 'http:' && LOOPBACK.has(base.hostname));
  if (!secure) throw new Error('SUPPORT_API_URL must use https (plain http is accepted for loopback only)');
  if (base.username || base.password || base.search || base.hash) {
    throw new Error('SUPPORT_API_URL must not contain credentials, a query or a fragment');
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/';

  return async function request(path, { method = 'GET', query, body, headers } = {}) {
    const url = new URL(path.replace(/^\/+/, ''), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
      throw new UpstreamError('UPSTREAM_PATH_REFUSED', { notSent: true });
    }
    for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);

    try {
      const response = await fetch(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (!response.ok) {
        await response.body?.cancel();
        const { status } = response;
        if (status === 401 || status === 403) throw new UpstreamError('UPSTREAM_AUTH_DENIED', { notSent: true });
        if (status === 404) throw new UpstreamError('UPSTREAM_NOT_FOUND', { notSent: true });
        if (status === 429) {
          const wait = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
          throw new UpstreamError('UPSTREAM_RATE_LIMITED', {
            notSent: true,
            retryAfterSeconds: Number.isFinite(wait) ? Math.min(Math.max(wait, 1), 3600) : undefined,
          });
        }
        if (status < 500) throw new UpstreamError('UPSTREAM_REJECTED', { notSent: true });
        throw new UpstreamError('UPSTREAM_UNAVAILABLE');
      }

      const chunks = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > maxBytes) throw new UpstreamError('UPSTREAM_TOO_LARGE');
        chunks.push(chunk);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      if (error?.name === 'TimeoutError') throw new UpstreamError('UPSTREAM_TIMEOUT');
      if (error instanceof SyntaxError) throw new UpstreamError('UPSTREAM_INVALID_RESPONSE');
      // A refused connection never reached the server; anything else might have.
      throw new UpstreamError('UPSTREAM_UNREACHABLE', { notSent: error?.cause?.code === 'ECONNREFUSED' });
    }
  };
}
