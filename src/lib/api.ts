let cachedToken: string | null = null;
let inFlightToken: Promise<string> | null = null;
let skipMetaToken = false;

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
  inFlightToken = null;
  skipMetaToken = true;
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
  const fromMeta = readMetaToken();
  if (fromMeta) {
    cachedToken = fromMeta;
    return fromMeta;
  }
  if (inFlightToken) return inFlightToken;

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
