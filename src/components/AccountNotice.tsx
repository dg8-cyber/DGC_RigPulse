import type { ReactNode } from 'react';
import { RefreshCw, Users } from 'lucide-react';
import { checkAccountAgain, useAccount, usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';

function CheckAgainButton() {
  const { account, checking } = useAccount();
  if (account?.status !== 'unknown') return null;
  return (
    <button
      type="button"
      disabled={checking}
      onClick={() => void checkAccountAgain()}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
    >
      <RefreshCw size={13} className={cn(checking && 'animate-spin')} />
      {checking ? 'Checking...' : 'Check Again'}
    </button>
  );
}

/** Explains on the first screen that the app runs as someone else than the person at the PC. */
export function AccountNotice() {
  const { account } = useAccount();
  if (!account || account.personalFeaturesAvailable) return null;
  return (
    <section
      role="status"
      className="flex flex-col justify-between gap-4 rounded-[20px] border border-amber-accent/40 bg-amber-accent/10 p-5 sm:flex-row sm:items-center"
    >
      <div className="flex items-start gap-3">
        <Users size={18} className="mt-0.5 shrink-0 text-amber-strong dark:text-amber-accent" />
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold text-ink">{account.title}</h2>
          {account.lines.map((line) => (
            <p key={line} className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary">
              {line}
            </p>
          ))}
        </div>
      </div>
      <CheckAgainButton />
    </section>
  );
}

/** Says on the other screens what is missing there. Shows nothing while personal features are on. */
export function PersonalOffNote({ children }: { children: ReactNode }) {
  if (!usePersonalOffReason()) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-accent/40 bg-amber-accent/10 px-4 py-3 text-[13px] leading-relaxed text-ink"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Users size={16} className="mt-0.5 shrink-0 text-amber-strong dark:text-amber-accent" />
        <span>{children}</span>
      </div>
      <CheckAgainButton />
    </div>
  );
}
