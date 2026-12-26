import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity, Search } from 'lucide-react';
import { type Found, SECTIONS, type NavSection, useFinder, useRoute, useSectionFindings } from '../shared/rig';
import { Overview } from './Overview';

const NAV: Array<[NavSection, string]> = [
  ['overview', 'Overview'], ['hardware', 'Hardware'], ['cleaner', 'Cleaner'], ['optimizer', 'Optimizer'],
  ['security', 'Security'], ['diagnostics', 'Diagnostics'], ['drivers', 'Drivers & Apps'], ['safety', 'Safety & Updates'],
];

function NavLink({ id, name, current }: { id: NavSection; name: string; current: boolean }) {
  const findings = useSectionFindings(id);
  return (
    <a href={`#/${id}`} aria-current={current ? 'page' : undefined}>
      {name}
      {findings.length > 0 && (
        <>
          <b aria-hidden="true" />
          <span className="sr-only">{`, ${findings.length} worth a look`}</span>
        </>
      )}
    </a>
  );
}

function Finder({ onClose, onPickApp }: { onClose(): void; onPickApp(): void }) {
  const [query, setQuery] = useState('');
  const found = useFinder(query);
  const dialog = useRef<HTMLDialogElement>(null);
  const { go } = useRoute();
  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);
  const pick = (f: Found) => {
    const el = dialog.current;
    if (el?.open) el.close();
    onClose();
    go(f.section, f.tab);
    if (f.kind === 'app') onPickApp();
  };
  return (
    <dialog ref={dialog} className="finder" aria-label="Find anything" onClose={onClose} onClick={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
      <div className="field">
        <Search size={18} aria-hidden />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a setting, an app or a place" aria-label="Find anything"
          onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) pick(found[0]); }} />
        <kbd>Esc</kbd>
      </div>
      <ul aria-label="What was found">
        {found.map((f) => (
          <li key={f.id}>
            <button onClick={() => pick(f)}><span>{f.title}</span><small>{f.detail}</small></button>
          </li>
        ))}
        {found.length === 0 && <li className="none">Nothing found for “{query}”.</li>}
      </ul>
    </dialog>
  );
}

function ComesNext({ section }: { section: NavSection }) {
  const name = SECTIONS.find((s) => s.id === section)?.name ?? section;
  return (
    <main className="next">
      <h1>{name}</h1>
      <p>This area comes next. Only the Overview works so far.</p>
      <a className="b go" href="#/overview">Back to the Overview</a>
    </main>
  );
}

export function App() {
  const { section } = useRoute();
  const [finding, setFinding] = useState(false);
  const [menu, setMenu] = useState(false);
  const [openMemoryTick, setOpenMemoryTick] = useState(0);
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    document.documentElement.dataset.look = 'your-pc';
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if ((e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        setFinding(true);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setMenu(false), [section]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    const onDown = (e: PointerEvent) => { if (e.target instanceof Node && !headerRef.current?.contains(e.target)) setMenu(false); };
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', onDown);
    return () => { removeEventListener('keydown', onKey); removeEventListener('pointerdown', onDown); };
  }, [menu]);
  // One picture unit of the chosen picture is a tenth of a rem: the page scales like the picture
  useLayoutEffect(() => {
    const fit = () => {
      const s = Math.min(innerWidth / 1600, innerHeight / 1000);
      const wide = s >= .85;
      const root = document.documentElement;
      root.classList.toggle('is-wide', wide);
      root.classList.toggle('is-narrow', !wide);
      // the header keeps the eight areas whenever the width has room for them, however low the window
      root.classList.toggle('is-navrow', !wide && innerWidth >= 1200);
      // an ultrawide window: the header spans the outer columns an open panel uses
      root.classList.toggle('is-roomy', wide && innerWidth / s - 1600 >= 520);
      root.style.fontSize = wide ? `${10 * s}px` : '';
      root.style.setProperty('--ox', wide ? `${(innerWidth - 1600 * s) / 2}px` : '0px');
      root.style.setProperty('--oy', wide ? `${(innerHeight - 1000 * s) / 2}px` : '0px');
    };
    fit();
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, []);
  return (
    <>
      <header ref={headerRef} className="top">
        <a className="brand" href="#/overview"><Activity size={24} strokeWidth={2.4} aria-hidden />RigPulse</a>
        <button className="menu" aria-expanded={menu} aria-controls="nav" onClick={() => setMenu(!menu)}>Menu</button>
        <nav id="nav" aria-label="Areas" className={menu ? 'shown' : ''}>
          {NAV.map(([id, name]) => <NavLink key={id} id={id} name={name} current={section === id} />)}
        </nav>
        <button className="find" onClick={() => setFinding(true)}><Search size={17} aria-hidden /><span>Find anything</span><kbd>Ctrl K</kbd></button>
      </header>
      {section === 'overview' ? <Overview openMemoryTick={openMemoryTick} /> : <ComesNext section={section} />}
      {finding && <Finder onClose={() => setFinding(false)} onPickApp={() => setOpenMemoryTick((n) => n + 1)} />}
    </>
  );
}
