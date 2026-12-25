export interface Design {
  id: string;
  name: string;
  idea: string;
  /** The folder in redesigns/ that holds it. */
  path: string;
}

/** Keys 1 to 6 in the gallery follow this order. */
export const DESIGNS: Design[] = [
  { id: 'today', name: 'Today', idea: 'RigPulse as it is now', path: 'current' },
  { id: 'chart-paper', name: 'Chart Paper', idea: 'Your PC as one long recording on chart paper, marked with a highlighter', path: 'chart-paper' },
  { id: 'exploded-view', name: 'Exploded View', idea: 'Your PC taken apart. You press the part itself', path: 'exploded-view' },
  { id: 'plain-english', name: 'Plain English', idea: 'No dashboard. RigPulse tells you in sentences that you can change', path: 'plain-english' },
  { id: 'faceplate', name: 'Faceplate', idea: 'A real control panel, with switches, meters and a display', path: 'faceplate' },
  { id: 'flight-deck', name: 'Flight Deck', idea: 'Dark and quiet until something needs you, then a short checklist', path: 'flight-deck' },
];
