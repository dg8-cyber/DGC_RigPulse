/** The first letter of an app, in place of its icon. */
export function AppTile({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-elevated font-display text-sm font-bold text-ink-secondary"
    >
      {[...name][0]?.toUpperCase()}
    </span>
  );
}
