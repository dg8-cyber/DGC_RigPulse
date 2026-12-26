/**
 * Stands between the page and the network. It has to run before anything in src/lib does, so every page
 * imports it first.
 *
 * - Demo (default): every /api request is answered by a simulated PC. Nothing leaves the page.
 * - Live (?data=live): reading goes to the real service, and everything that would change something is
 *   answered here.
 */
import { isLive, scenario } from '../params';
import { type DemoPc, createPc } from './pc';

const API = /^(?:https?:\/\/[^/]+|file:\/\/(?:\/[a-z]:)?)?(\/api\/.*)$/i;
const READ_ONLY = 'This preview only reads. Nothing on your PC was changed.';

function isAllowedLiveWrite(rawUrl: string): boolean {
  try {
    const pathname = new URL(rawUrl, 'http://local').pathname;
    return pathname === '/api/session' || pathname === '/api/session/exchange';
  } catch {
    return false;
  }
}

export const demoPc: DemoPc | null = isLive ? null : createPc(scenario);

const realFetch = window.fetch.bind(window);
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = API.exec(url)?.[1];
  if (!path) return realFetch(input, init);
  const request = input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const signal = init?.signal ?? request?.signal;

  if (!demoPc) {
    const isRead = method === 'GET' || method === 'HEAD';
    return isRead || isAllowedLiveWrite(path) ? realFetch(input, init) : reply(403, { ok: false, error: READ_ONLY });
  }
  if (demoPc.isOffline) {
    await new Promise((resolve) => setTimeout(resolve, 80));
    throw new TypeError('Failed to fetch');
  }
  const text = typeof init?.body === 'string' ? init.body : request && method !== 'GET' ? await request.text() : '';
  const { status, body } = await demoPc.answer(method, path, text ? JSON.parse(text) : {}, signal);
  return reply(status, body);
};

if (demoPc) {
  const pc = demoPc;

  class DemoEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readonly url: string;
    readonly withCredentials = false;
    readyState = DemoEventSource.CONNECTING;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    private stop: (() => void) | null = null;

    constructor(url: string | URL) {
      super();
      this.url = String(url);
      setTimeout(() => {
        if (this.readyState === DemoEventSource.CLOSED) return;
        if (pc.isOffline) {
          this.readyState = DemoEventSource.CLOSED;
          this.onerror?.(new Event('error'));
          return;
        }
        this.readyState = DemoEventSource.OPEN;
        this.onopen?.(new Event('open'));
        this.stop = pc.listen((event, data) => this.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) })));
      }, 30);
    }

    close() {
      this.readyState = DemoEventSource.CLOSED;
      this.stop?.();
      this.stop = null;
    }
  }
  window.EventSource = DemoEventSource as unknown as typeof EventSource;
}
