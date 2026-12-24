const SESSION_STORAGE_KEY = 'rigpulse:session-token';

let cachedToken: string | null = null;
let pendingBootstrapNonce: string | null = null;
let inFlightToken: Promise<string> | null = null;
let tokenGeneration = 0;
let skipMetaToken = false;

function readBootstrapFromLocation(): void {
  try {
    const hash = window.location.hash || '';
    const nonceMatch = hash.match(/(?:^#|&)rigpulse_nonce=([a-f0-9]{32,128})(?:&|$)/i);
    if (nonceMatch?.[1]) {
      pendingBootstrapNonce = nonceMatch[1];
      const cleanUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', cleanUrl);
      return;
    }
    const stored = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (stored && /^[a-f0-9]{32,128}$/i.test(stored)) {
      cachedToken = stored;
    }
  } catch {
    // ignore non-browser or restricted storage environments
  }
}

// Consume and scrub launcher hash nonce immediately on module initialization
readBootstrapFromLocation();

function readMetaToken(): string | null {
  if (skipMetaToken) return null;
  const meta = document.querySelector('meta[name="rigpulse-token"]');
  const content = meta?.getAttribute('content');
  if (content && content !== '__RIGPULSE_TOKEN__') {
    return content;
  }
  return null;
}

export function resetSessionToken(expectedToken?: string): void {
  if (expectedToken !== undefined && cachedToken !== expectedToken) {
    return;
  }
  tokenGeneration += 1;
  cachedToken = null;
  pendingBootstrapNonce = null;
  inFlightToken = null;
  skipMetaToken = true;
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function parseJsonSafe(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function getSessionToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  if (inFlightToken) return inFlightToken;

  // Exchange single-use launcher bootstrap nonce for the session bearer token
  if (pendingBootstrapNonce) {
    const nonce = pendingBootstrapNonce;
    const gen = tokenGeneration;
    const reqPromise = (async () => {
      const res = await request('/api/session/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce }),
        cache: 'no-store',
      });
      const text = await res.text();
      const data = parseJsonSafe(text) as { ok?: boolean; token?: string; error?: string } | null;
      // Consume single-use nonce only on valid token receipt or explicit server rejection (preserve across 5xx, network errors, and 200-without-token)
      if (
        pendingBootstrapNonce === nonce &&
        ((res.ok && Boolean(data?.token)) ||
          res.status === 400 ||
          res.status === 401 ||
          res.status === 403)
      ) {
        pendingBootstrapNonce = null;
      }
      if (!res.ok || !data?.token) {
        throw new ApiRequestError(
          data?.error || `Could not exchange DGC_RigPulse launch nonce (${res.status}).`,
          res.status
        );
      }
      if (gen !== tokenGeneration) {
        return getSessionToken();
      }
      cachedToken = data.token;
      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, data.token);
      } catch {
        // ignore storage restrictions
      }
      return data.token;
    })();
    inFlightToken = reqPromise;
    try {
      return await reqPromise;
    } finally {
      if (inFlightToken === reqPromise) {
        inFlightToken = null;
      }
    }
  }

  const fromMeta = readMetaToken();
  if (fromMeta) {
    cachedToken = fromMeta;
    return fromMeta;
  }

  const gen = tokenGeneration;
  const reqPromise = (async () => {
    const res = await request('/api/session', { cache: 'no-store' });
    const text = await res.text();
    const data = parseJsonSafe(text) as { ok?: boolean; token?: string; error?: string } | null;
    if (!res.ok || !data?.token) {
      throw new ApiRequestError(
        data?.error || `Could not authenticate local DGC_RigPulse session (${res.status}).`,
        res.status
      );
    }
    if (gen !== tokenGeneration) {
      return getSessionToken();
    }
    cachedToken = data.token;
    return data.token;
  })();
  inFlightToken = reqPromise;

  try {
    return await reqPromise;
  } finally {
    if (inFlightToken === reqPromise) {
      inFlightToken = null;
    }
  }
}

export class ApiRequestError extends Error {
  output?: string;
  status: number;
  payload?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    output?: string,
    payload?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.output = output;
    this.payload = payload;
  }
}

/** When the connection is lost, the browser only says "Failed to fetch". Say what that means instead. */
async function request(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch (err) {
    if (init.signal?.aborted) throw err;
    throw new ApiRequestError(
      'RigPulse did not answer. If this keeps happening, close this window and open RigPulse again.',
      0
    );
  }
}

async function fetchWithToken(
  path: string,
  init: RequestInit,
  retried = false
): Promise<{ res: Response; data: Record<string, unknown> | null; rawText: string }> {
  const token = await getSessionToken();
  const headers = new Headers(init.headers);
  headers.set('X-RigPulse-Token', token);

  const res = await request(path, {
    ...init,
    headers,
    cache: 'no-store',
  });

  if (res.status === 401 && !retried) {
    resetSessionToken(token);
    return fetchWithToken(path, init, true);
  }

  const rawText = await res.text();
  const parsed = parseJsonSafe(rawText);
  const data =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  return { res, data, rawText };
}

function extractErrorMessage(
  data: Record<string, unknown> | null,
  rawText: string,
  status: number
): string {
  const candidates = [data?.error, data?.pingError, data?.message];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
  }
  if (rawText && !data) {
    return rawText.slice(0, 200);
  }
  return `Request failed (${status})`;
}

function unwrapApiResponse<T>(
  res: Response,
  data: Record<string, unknown> | null,
  rawText: string
): T {
  if (!res.ok || data?.ok === false) {
    throw new ApiRequestError(
      extractErrorMessage(data, rawText, res.status),
      res.status,
      typeof data?.output === 'string' ? data.output : undefined,
      data ?? undefined
    );
  }
  if (!data) {
    throw new ApiRequestError(`Invalid JSON response (${res.status})`, res.status);
  }
  return data as T;
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const { res, data, rawText } = await fetchWithToken(path, { method: 'GET', signal });
  return unwrapApiResponse<T>(res, data, rawText);
}

export async function apiPost<T>(
  path: string,
  body: Record<string, unknown> = {},
  signal?: AbortSignal
): Promise<T> {
  const { res, data, rawText } = await fetchWithToken(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  return unwrapApiResponse<T>(res, data, rawText);
}
