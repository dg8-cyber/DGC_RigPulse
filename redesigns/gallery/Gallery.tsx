import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DESIGNS } from '../designs';
import { isGalleryKey } from '../shared/embed';

const SCENARIOS = [
  ['typical', 'Three things to look at'],
  ['healthy', 'All good (laptop)'],
  ['trouble', 'In trouble'],
  ['checking', 'Still checking'],
  ['offline', 'Service stopped'],
];
const WIDTHS = [
  ['full', 'Full', '100%'],
  ['half', 'Half', '1000px'],
  ['narrow', 'Narrow', '420px'],
];

interface View {
  design: string;
  scenario: string;
  theme: string;
  width: string;
  data: string;
}
const FIRST: View = { design: 'today', scenario: 'typical', theme: 'light', width: 'full', data: 'demo' };

/** The address keeps what is shown, so that a reload changes nothing. */
function readView(): View {
  const view = { ...FIRST, ...Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))) };
  return DESIGNS.some(({ id }) => id === view.design) ? view : { ...view, design: FIRST.design };
}

function Choice({ label, value, options, onChange }: { label: string; value: string; options: string[][]; onChange: (value: string) => void }) {
  return (
    <div role="group" aria-label={label} className="choice">
      {options.map(([id, name]) => (
        <button key={id} type="button" aria-pressed={id === value} onClick={() => onChange(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}

export function Gallery() {
  const [view, setView] = useState(readView);
  const [isBuilt, setIsBuilt] = useState<boolean | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const route = useRef('');
  const { design, scenario, theme, width, data } = view;
  const { name, idea, path } = DESIGNS.find(({ id }) => id === design)!;
  const change = useCallback((next: Partial<View>) => setView((before) => ({ ...before, ...next })), []);
  const tell = (message: object) => frame.current?.contentWindow?.postMessage(message, '*');

  useEffect(() => {
    window.history.replaceState(null, '', `#${new URLSearchParams({ ...view })}`);
  }, [view]);

  useEffect(() => {
    if (__BUILT_DESIGNS__) {
      setIsBuilt(__BUILT_DESIGNS__.includes(path));
      return;
    }
    let isCurrent = true;
    setIsBuilt(null);
    fetch(`/redesigns/${path}/index.html`, { method: 'HEAD' }).then(
      ({ ok }) => isCurrent && setIsBuilt(ok),
      () => isCurrent && setIsBuilt(false)
    );
    return () => {
      isCurrent = false;
    };
  }, [path]);

  // A new theme is sent to the open page. Everything else loads the page again.
  const newestTheme = useRef(theme);
  newestTheme.current = theme;
  const address = useMemo(() => {
    const query = new URLSearchParams({ scenario, data, theme: newestTheme.current });
    return `${__BUILT_DESIGNS__ ? `./${path}.html` : `/redesigns/${path}/index.html`}?${query}${route.current}`;
  }, [path, scenario, data]);
  useEffect(() => tell({ type: 'rig:theme', theme }), [theme]);

  useEffect(() => {
    const press = (key: string) => {
      if (/t/i.test(key)) setView((before) => ({ ...before, theme: before.theme === 'dark' ? 'light' : 'dark' }));
      else change({ design: DESIGNS[Number(key) - 1].id });
    };
    const onKey = (event: KeyboardEvent) => {
      if (isGalleryKey(event)) press(event.key);
    };
    const onMessage = ({ source, data: message }: MessageEvent<{ type?: string; hash?: string; key?: string } | null>) => {
      if (source !== frame.current?.contentWindow) return;
      if (message?.type === 'rig:route') route.current = message.hash ?? '';
      if (message?.type === 'rig:key' && message.key) press(message.key);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('message', onMessage);
    };
  }, [change]);

  return (
    <div className="gallery" data-look={theme}>
      <header>
        <nav aria-label="Designs">
          {DESIGNS.map(({ id, name: label, idea: hint }, index) => (
            <button key={id} type="button" title={`${hint} (key ${index + 1})`} aria-current={id === design ? 'page' : undefined} onClick={() => change({ design: id })}>
              {label}
            </button>
          ))}
        </nav>
        <select aria-label="How the PC is doing" value={scenario} disabled={data === 'live'} onChange={(event) => change({ scenario: event.target.value })}>
          {SCENARIOS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button type="button" disabled={data === 'live'} title="Finish the slow check at once" onClick={() => tell({ type: 'rig:skip-slow-check' })}>
          Skip the 30 seconds
        </button>
        <Choice label="Which PC" value={data} options={[['demo', 'Demo'], ...(__BUILT_DESIGNS__ ? [] : [['live', 'This PC']])]} onChange={(value) => change({ data: value })} />
        <Choice label="Window width" value={width} options={WIDTHS} onChange={(value) => change({ width: value })} />
        <button type="button" title="Key T" onClick={() => change({ theme: theme === 'dark' ? 'light' : 'dark' })}>
          {theme === 'dark' ? 'Light' : 'Dark'}
        </button>
      </header>
      <div className="stage">
        {isBuilt && <iframe key={address} ref={frame} src={address} title={name} style={{ width: WIDTHS.find(([id]) => id === width)?.[2] }} />}
        {isBuilt === false && (
          <p>
            <b>{name}</b> is not built yet. {idea}.
          </p>
        )}
      </div>
    </div>
  );
}
