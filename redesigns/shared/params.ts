/** What the address of a design page asks for: ?scenario=typical&theme=dark&data=demo */
export const SCENARIOS = ['typical', 'healthy', 'trouble', 'checking', 'offline'] as const;
export type Scenario = (typeof SCENARIOS)[number];
export type Theme = 'light' | 'dark';

const params = new URLSearchParams(window.location.search);
const asked = params.get('scenario') as Scenario;

export const scenario: Scenario = SCENARIOS.includes(asked) ? asked : 'typical';
export const isLive = params.get('data') === 'live';
export const askedTheme: Theme | null =
  params.get('theme') === 'dark' ? 'dark' : params.get('theme') === 'light' ? 'light' : null;
