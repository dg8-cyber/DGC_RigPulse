/** How a page and the gallery around it talk. Both can be files on disk, so only messages get across. */
const KEYS = /^[1-6t]$/i;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export const isGalleryKey = (event: KeyboardEvent) =>
  KEYS.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey && !event.defaultPrevented && !isTyping(event.target);

/** Tells the gallery which screen is open, and hands it the keys that switch designs. */
export function talkToGallery({ hasRoutes }: { hasRoutes: boolean }): void {
  if (window.parent === window) return;
  const tell = (message: object) => window.parent.postMessage(message, '*');
  window.addEventListener('keydown', (event) => {
    if (isGalleryKey(event)) tell({ type: 'rig:key', key: event.key });
  });
  if (hasRoutes) window.addEventListener('hashchange', () => tell({ type: 'rig:route', hash: window.location.hash }));
}
