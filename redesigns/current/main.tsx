// The network has to be replaced before the app runs, so this stays the first import
import { demoPc } from '../shared/demo/install';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import App from '../../src/App';
import { talkToGallery } from '../shared/embed';
import { askedTheme } from '../shared/params';

try {
  if (askedTheme) localStorage.setItem('rigpulse:theme', askedTheme);
} catch {
  // It starts in the light theme then
}

// The app keeps its theme to itself, so its own button has to change it
window.addEventListener('message', ({ data }: MessageEvent<{ type?: string; theme?: string } | null>) => {
  const isDark = document.documentElement.classList.contains('dark');
  if (data?.type === 'rig:theme' && isDark !== (data.theme === 'dark')) {
    [...document.querySelectorAll('button')].find((button) => /^(Dark|Light) Mode$/.test(button.textContent ?? ''))?.click();
  }
  if (data?.type === 'rig:skip-slow-check') demoPc?.skipSlowCheck();
});
talkToGallery({ hasRoutes: true });

// The app has no addresses for its screens. So that the gallery can open the same screen in every design,
// an address like #/security/firewall presses the app's own buttons, and pressing them changes the address.
const SCREENS: Record<string, [name: string, tabs: Record<string, string>]> = {
  overview: ['Overview', {}],
  hardware: ['Hardware', {}],
  cleaner: ['Deep Cleaner', { caches: 'Cache Cleaner', storage: 'Disk Space Explorer' }],
  optimizer: ['Optimizer', { tweaks: 'Tweaks (', startup: 'Startup Apps (', tasks: 'Scheduled Tasks', services: '3rd-Party Services' }],
  security: ['Security', { checkup: 'Security Checkup', threats: 'Virus Scan', firewall: 'Firewall Apps', exclusions: 'Antivirus Exclusions', privacy: 'Camera, Mic' }],
  diagnostics: ['Diagnostics', { integrity: 'Windows File Repair', network: 'Internet Health', sockets: 'App Connections', reliability: 'Crash History' }],
  drivers: ['Drivers & Apps', { inventory: 'Installed Drivers', wua: 'Driver Updates', winget: 'App Updates' }],
  safety: ['Safety & Updates', {}],
};
const readAddress = () => window.location.hash.replace(/^#\/?/, '').split('/');
const startsWith = (name: string) => (button: HTMLButtonElement) => button.textContent?.trim().startsWith(name);

/** The menu only shows once the app knows the PC, and tabs once their screen is there. */
async function press(where: string, name: string): Promise<void> {
  for (let tries = 0; tries < 60; tries += 1) {
    const button = [...document.querySelectorAll<HTMLButtonElement>(where)].find(startsWith(name));
    if (button) return button.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
async function followAddress(): Promise<void> {
  const [section, tab] = readAddress();
  const [name, tabs] = SCREENS[section] ?? SCREENS.overview;
  await press('nav button', name);
  if (tabs[tab]) await press('main button', tabs[tab]);
}
window.addEventListener('hashchange', () => void followAddress());
if (window.location.hash) void followAddress();

window.addEventListener('click', ({ target, isTrusted }) => {
  const button = target instanceof Element ? target.closest('button') : null;
  if (!isTrusted || !button) return;
  const isMenu = Boolean(button.closest('nav'));
  const section = isMenu ? Object.keys(SCREENS).find((id) => startsWith(SCREENS[id][0])(button)) : readAddress()[0];
  const tab = isMenu || !section ? undefined : Object.entries(SCREENS[section]?.[1] ?? {}).find(([, name]) => startsWith(name)(button))?.[0];
  if (!section || (!isMenu && !tab)) return;
  // Without a hashchange event, which would press the button a second time
  window.history.replaceState(null, '', `#/${section}${tab ? `/${tab}` : ''}`);
  window.parent.postMessage({ type: 'rig:route', hash: window.location.hash }, '*');
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
