export interface Design {
  id: string;
  name: string;
  idea: string;
  /** The folder in redesigns/ that holds it. */
  path: string;
}

/** The number keys in the gallery follow this order. */
export const DESIGNS: Design[] = [
  { id: 'today', name: 'Today', idea: 'RigPulse as it is now', path: 'current' },
  { id: 'your-pc', name: 'Your PC in 3D', idea: 'Your PC on the screen, lit by its live numbers. You point at a part and click it', path: 'your-pc' },
];
