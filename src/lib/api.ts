const SESSION_STORAGE_KEY = 'rigpulse:session-token';

let cachedToken: string | null = null;
let pendingBootstrapNonce: string | null = null;
let inFlightToken: Promise<string> | null = null;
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

export function resetSessionToken(): void {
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
    pendingBootstrapNonce = null;
    inFlightToken = (async () => {
      const res = await fetch('/api/session/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nonce }),
        cache: 'no-store',
      });
      const text = await res.text();
      const data = parseJsonSafe(text) as { ok?: boolean; token?: string; error?: string } | null;
      if (!res.ok || !data?.token) {
        throw new Error(
          data?.error || `Could not exchange DGC_RigPulse launch nonce (${res.status}).`
        );
      }
      cachedToken = data.token;
      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, data.token);
      } catch {
        // ignore storage restrictions
      }
      return cachedToken;
    })();
    try {
      return await inFlightToken;
    } finally {
      inFlightToken = null;
    }
  }

  const fromMeta = readMetaToken();
  if (fromMeta) {
    cachedToken = fromMeta;
    return fromMeta;
  }

  inFlightToken = (async () => {
    const res = await fetch('/api/session', { cache: 'no-store' });
    const text = await res.text();
    const data = parseJsonSafe(text) as { ok?: boolean; token?: string; error?: string } | null;
    if (!res.ok || !data?.token) {
      throw new Error(
        data?.error || `Could not authenticate local DGC_RigPulse session (${res.status}).`
      );
    }
    cachedToken = data.token;
    return cachedToken;
  })();

  try {
    return await inFlightToken;
  } finally {
    inFlightToken = null;
  }
}

export class ApiRequestError extends Error {
  output?: string;
  status: number;

  constructor(message: string, status: number, output?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.output = output;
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

  const res = await fetch(path, {
    ...init,
    headers,
    cache: 'no-store',
  });

  if (res.status === 401 && !retried) {
    resetSessionToken();
    return fetchWithToken(path, init, true);
  }

  const rawText = await res.text();
  const parsed = parseJsonSafe(rawText);
  const data =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  return { res, data, rawText };
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const { res, data, rawText } = await fetchWithToken(path, { method: 'GET', signal });
  if (!res.ok || data?.ok === false) {
    const errMsg =
      (typeof data?.error === 'string' && data.error) ||
      (rawText && !data ? rawText.slice(0, 200) : '') ||
      `Request failed (${res.status})`;
    throw new ApiRequestError(
      errMsg,
      res.status,
      typeof data?.output === 'string' ? data.output : undefined
    );
  }
  if (!data) {
    throw new ApiRequestError(`Invalid JSON response (${res.status})`, res.status);
  }
  return data as T;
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
  if (!res.ok || data?.ok === false) {
    const errMsg =
      (typeof data?.error === 'string' && data.error) ||
      (rawText && !data ? rawText.slice(0, 200) : '') ||
      `Request failed (${res.status})`;
    throw new ApiRequestError(
      errMsg,
      res.status,
      typeof data?.output === 'string' ? data.output : undefined
    );
  }
  if (!data) {
    throw new ApiRequestError(`Invalid JSON response (${res.status})`, res.status);
  }
  return data as T;
}
