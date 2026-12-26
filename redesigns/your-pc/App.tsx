import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Activity, Search } from 'lucide-react';
import { type Found, SECTIONS, type NavSection, useFinder, useRoute, useSectionFindings } from '../shared/rig';
import { Hardware } from './Hardware';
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
      {findings.length > 0 && <b aria-label={`, ${findings.length} worth a look`} />}
    </a>
  );
}

function Finder({ onClose }: { onClose(): void }) {
  const [query, setQuery] = useState('');
  const found = useFinder(query);
  const dialog = useRef<HTMLDialogElement>(null);
  const { go } = useRoute();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const pick = (f: Found) => {
    onClose();
    go(f.section, f.tab);
  };
  return (
    <dialog ref={dialog} className="finder" aria-label="Find anything" onClose={onClose} onClick={(e) => { if (e.target === dialog.current) dialog.current.close(); }}>
      <div className="field">
        <Search size={18} aria-hidden />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a setting, an app or a place" aria-label="Find anything"
          onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) pick(found[0]); }} />
        <kbd>Esc</kbd>
      </div>
      <ul role="listbox" aria-label="What was found">
        {found.map((f) => (
          <li key={f.id} role="option" aria-selected={false}>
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
      <header className="top">
        <a className="brand" href="#/overview"><Activity size={24} strokeWidth={2.4} aria-hidden />RigPulse</a>
        <button className="menu" aria-expanded={menu} aria-controls="nav" onClick={() => setMenu(!menu)}>Menu</button>
        <nav id="nav" aria-label="Areas" className={menu ? 'shown' : ''}>
          {NAV.map(([id, name]) => <NavLink key={id} id={id} name={name} current={section === id} />)}
        </nav>
        <button className="find" onClick={() => setFinding(true)}><Search size={17} aria-hidden /><span>Find anything</span><kbd>Ctrl K</kbd></button>
      </header>
      {section === 'overview' ? <Overview /> : section === 'hardware' ? <Hardware /> : <ComesNext section={section} />}
      {finding && <Finder onClose={() => setFinding(false)} />}
    </>
  );
}
