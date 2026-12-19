let cachedToken: string | null = null;

function readMetaToken(): string | null {
  const meta = document.querySelector('meta[name="rigpulse-token"]');
  const content = meta?.getAttribute('content');
  if (content && content !== '__RIGPULSE_TOKEN__') {
    return content;
  }
  return null;
}

export async function getSessionToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  const fromMeta = readMetaToken();
  if (fromMeta) {
    cachedToken = fromMeta;
    return fromMeta;
  }
  const res = await fetch('/api/session', { cache: 'no-store' });
  const data = (await res.json()) as { ok?: boolean; token?: string; error?: string };
  if (!res.ok || !data.token) {
    throw new Error(data.error || 'Could not authenticate local RigPulse session.');
  }
  cachedToken = data.token;
  return cachedToken;
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const token = await getSessionToken();
  const res = await fetch(path, {
    method: 'GET',
    headers: { 'X-RigPulse-Token': token },
    cache: 'no-store',
    signal,
  });
  const data = await res.json();
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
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

export async function apiPost<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const token = await getSessionToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-RigPulse-Token': token,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data?.ok === false) {
    throw new ApiRequestError(
      data?.error || `Request failed (${res.status})`,
      res.status,
      typeof data?.output === 'string' ? data.output : undefined
    );
  }
  return data as T;
}
