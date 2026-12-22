import { useSyncExternalStore } from 'react';
import type { AccountStatus } from '../types/rigpulse';
import { apiGet } from './api';

interface AccountState {
  account: AccountStatus | null;
  checking: boolean;
}

let state: AccountState = { account: null, checking: false };
const listeners = new Set<() => void>();

function update(next: Partial<AccountState>) {
  state = { ...state, ...next };
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useAccount(): AccountState {
  return useSyncExternalStore(subscribe, () => state);
}

export function setAccount(account: AccountStatus): void {
  update({ account });
}

/** Asks the service to compare the accounts once more, after a check that could not be completed. */
export async function checkAccountAgain(): Promise<void> {
  update({ checking: true });
  try {
    const res = await apiGet<{ ok: true; account: AccountStatus }>('/api/profile');
    update({ account: res.account });
  } catch {
    // Nothing was confirmed, so the notice stays and the person can try again
  } finally {
    update({ checking: false });
  }
}

/**
 * Why features that belong to one person are turned off, or null while they can be used. It is worded
 * to follow "... are not shown", so it starts with "because" or "until".
 */
export function usePersonalOffReason(): string | null {
  const { account } = useAccount();
  return account && !account.personalFeaturesAvailable ? account.reason : null;
}
