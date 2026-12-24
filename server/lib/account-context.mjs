import { runPowerShellJson } from './ps.mjs';

/*
 * HKCU, %LOCALAPPDATA%, %TEMP% and the Recycle Bin belong to the Windows account this service runs as,
 * which is not always the person sitting at the PC:
 *   - DGC_RigPulse.exe asks for administrator rights. Someone who is not an administrator types another
 *     account's password there, and the service then runs as that other account.
 *   - Windows 11's Administrator protection runs elevated apps as a separate hidden "ADMIN_<name>" account.
 *
 * Personal features therefore stay off unless the account signed in to this Windows session is confirmed
 * to be the one the service runs as. They are blocked rather than redirected: an elevated process that
 * writes into another account's registry or folders can be misled by links planted there.
 */

const SID_RE = /^S-1-\d+(?:-\d+)+$/i;
const ADMINISTRATOR_PROTECTION_MODE = 2;
const ADMINISTRATOR_PROTECTION_ACCOUNT_RE = /^admin_/i;

// sihost.exe comes first: Windows starts it once for the person who signs in. explorer.exe can also run as
// the service account, because "Open in Explorer" starts it from here.
const DESKTOP_PROCESSES = ['sihost.exe', 'explorer.exe'];

const ACCOUNT_SCRIPT = `
  $me = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId

  $desktop = @()
  try {
    $filter = "SessionId = $sessionId AND (Name = 'sihost.exe' OR Name = 'explorer.exe')"
    foreach ($proc in @(Get-CimInstance -ClassName Win32_Process -Filter $filter -ErrorAction Stop)) {
      try {
        $owner = Invoke-CimMethod -InputObject $proc -MethodName GetOwnerSid -ErrorAction Stop
        if ($owner.Sid) {
          $desktop += [PSCustomObject]@{ process = [string]$proc.Name; sid = [string]$owner.Sid }
        }
      } catch {}
    }
  } catch {}

  # Windows' own sign-in record for this session, used when the desktop processes can't be read
  $signInSid = $null
  try {
    $key = "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Authentication\\LogonUI\\SessionData\\$sessionId"
    $signInSid = [string](Get-ItemProperty -LiteralPath $key -Name LoggedOnUserSID -ErrorAction Stop).LoggedOnUserSID
  } catch {}

  $approvalMode = $null
  try {
    $policy = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System'
    $approvalMode = [int](Get-ItemProperty -LiteralPath $policy -Name TypeOfAdminApprovalMode -ErrorAction Stop).TypeOfAdminApprovalMode
  } catch {}

  $names = @{}
  foreach ($sid in @(@($desktop | ForEach-Object { $_.sid }) + $signInSid | Where-Object { $_ } | Select-Object -Unique)) {
    try {
      $names[$sid] = [string](New-Object System.Security.Principal.SecurityIdentifier($sid)).Translate([System.Security.Principal.NTAccount]).Value
    } catch {}
  }

  [PSCustomObject]@{
    sessionId = $sessionId
    service = [PSCustomObject]@{ sid = [string]$me.User.Value; name = [string]$me.Name }
    desktop = @($desktop)
    signInSid = $signInSid
    names = $names
    adminApprovalMode = $approvalMode
  } | ConvertTo-Json -Depth 4 -Compress
`;

function toAccount(sid, name) {
  const cleanSid = typeof sid === 'string' ? sid.trim().toUpperCase() : '';
  if (!SID_RE.test(cleanSid)) return null;
  const cleanName = typeof name === 'string' ? name.trim() : '';
  return { sid: cleanSid, name: cleanName || null };
}

function findSignedInAccount(raw, service) {
  const names = raw?.names && typeof raw.names === 'object' ? raw.names : {};
  const desktop = Array.isArray(raw?.desktop) ? raw.desktop : raw?.desktop ? [raw.desktop] : [];
  const fromSignIn = toAccount(raw?.signInSid, names[raw?.signInSid]);

  for (const processName of DESKTOP_PROCESSES) {
    const owners = new Map();
    for (const entry of desktop) {
      if (String(entry?.process || '').toLowerCase() !== processName) continue;
      const account = toAccount(entry.sid, names[entry.sid]);
      if (account) owners.set(account.sid, account);
    }
    if (owners.size === 1) return owners.values().next().value;
    if (owners.size > 1) {
      return (
        owners.get(fromSignIn?.sid) ?? Array.from(owners.values()).find((o) => o.sid !== service.sid)
      );
    }
  }
  return fromSignIn;
}

/**
 * Compares the account this service runs as with the one signed in to the same Windows session.
 * Accounts are compared by SID, because names can be renamed or repeated across a PC and a domain.
 */
export function evaluateAccountContext(raw) {
  const service = toAccount(raw?.service?.sid, raw?.service?.name);
  const context = {
    status: 'unknown',
    serviceAccount: service,
    signedInAccount: null,
    administratorProtection: false,
  };
  if (!service) return context;

  // Session 0 has no desktop, so nobody else is signed in there (a remote shell or an automated run)
  if (raw.sessionId === 0) return { ...context, status: 'same' };

  const signedIn = findSignedInAccount(raw, service);
  if (!signedIn) return context;
  if (signedIn.sid === service.sid) {
    return { ...context, status: 'same', signedInAccount: signedIn };
  }
  return {
    ...context,
    status: 'different',
    signedInAccount: signedIn,
    administratorProtection:
      raw.adminApprovalMode === ADMINISTRATOR_PROTECTION_MODE &&
      ADMINISTRATOR_PROTECTION_ACCOUNT_RE.test(shortAccountName(service.name)),
  };
}

// Development and tests outside Windows: there is no second account to mix up
const OUTSIDE_WINDOWS = Object.freeze({
  status: 'same',
  serviceAccount: null,
  signedInAccount: null,
  administratorProtection: false,
});

let cachedContext = null;
let cachedUnknownContext = null;
let cachedUnknownAt = 0;
let contextInFlight = null;
const UNKNOWN_RETRY_COOLDOWN_MS = 10_000;

export async function getAccountContext() {
  if (cachedContext) return cachedContext;
  if (process.platform !== 'win32') return OUTSIDE_WINDOWS;
  if (cachedUnknownContext && Date.now() - cachedUnknownAt < UNKNOWN_RETRY_COOLDOWN_MS) {
    return cachedUnknownContext;
  }
  if (contextInFlight) return contextInFlight;
  contextInFlight = (async () => {
    const res = await runPowerShellJson(ACCOUNT_SCRIPT, { timeoutMs: 20000 });
    const context = evaluateAccountContext(res.ok ? res.data : null);
    // Neither account can change while this process lives, but a failed check retries after a short cooldown
    if (context.status !== 'unknown') {
      cachedContext = context;
      cachedUnknownContext = null;
    } else {
      cachedUnknownContext = context;
      cachedUnknownAt = Date.now();
    }
    return context;
  })();
  try {
    return await contextInFlight;
  } finally {
    contextInFlight = null;
  }
}

/** Test hook: pretend a check already gave this result. Pass null to go back to the real check. */
export function setAccountContextForTests(context) {
  cachedContext = context;
}

function shortAccountName(fullName) {
  return String(fullName || '')
    .split('\\')
    .pop()
    .trim();
}

function accountLabels({ serviceAccount, signedInAccount }) {
  if (!serviceAccount?.name || !signedInAccount?.name) return null;
  const service = shortAccountName(serviceAccount.name);
  const signedIn = shortAccountName(signedInAccount.name);
  // Same name on this PC and on a domain: only the full names tell them apart
  return service.toLowerCase() === signedIn.toLowerCase()
    ? { service: serviceAccount.name, signedIn: signedInAccount.name }
    : { service, signedIn };
}

function describeReason(context) {
  if (context.status === 'unknown') {
    return 'until DGC_RigPulse can confirm that it is running as the person signed in to Windows';
  }
  const labels = accountLabels(context);
  if (!labels) {
    return 'because DGC_RigPulse is running as a different Windows account than the one signed in';
  }
  return context.administratorProtection
    ? `because Administrator protection in Windows 11 runs DGC_RigPulse as "${labels.service}" instead of "${labels.signedIn}"`
    : `because DGC_RigPulse is running as "${labels.service}" while "${labels.signedIn}" is signed in to Windows`;
}

const WHAT_IS_OFF =
  'personal settings and startup apps, temporary files, browser and app caches, the Recycle Bin, and camera, microphone and location history. Features for the whole PC still work.';

/** Everything the app window needs to explain the situation. Contains names, so authenticated routes only. */
export function describeAccountContext(context) {
  const personalFeaturesAvailable = context.status === 'same';
  const base = { status: context.status, personalFeaturesAvailable };
  if (personalFeaturesAvailable) return { ...base, title: null, lines: [], reason: null };

  const reason = describeReason(context);
  if (context.status === 'unknown') {
    return {
      ...base,
      title: 'Could not confirm which Windows account this is',
      lines: [
        'DGC_RigPulse could not check whether it is running as the person signed in to Windows.',
        `So that nothing changes on the wrong account, everything that belongs to one person is turned off for now: ${WHAT_IS_OFF}`,
      ],
      reason,
    };
  }

  const labels = accountLabels(context);
  let who = 'DGC_RigPulse is running as a different Windows account than the one you are signed in to.';
  if (labels) {
    who = context.administratorProtection
      ? `You are signed in to Windows as "${labels.signedIn}". Administrator protection is turned on in Windows 11, so Windows runs DGC_RigPulse as a separate hidden account, "${labels.service}".`
      : `You are signed in to Windows as "${labels.signedIn}", but DGC_RigPulse is running as "${labels.service}", the administrator account that was used to open it.`;
  }
  return {
    ...base,
    title: 'DGC_RigPulse is running as a different Windows account',
    lines: [
      who,
      `So that nothing changes on the wrong account, everything that belongs to one person is turned off: ${WHAT_IS_OFF}`,
      context.administratorProtection
        ? 'They stay off while Administrator protection is turned on.'
        : 'To use the rest for your own account, that account has to be an administrator.',
    ],
    reason,
  };
}

/** Returns null when personal features may be used, otherwise the refusal to send back as the result. */
export async function getPersonalFeaturesBlock() {
  const context = await getAccountContext();
  if (context.status === 'same') return null;
  return {
    ok: false,
    status: 403,
    code: context.status === 'different' ? 'different-account' : 'account-unknown',
    error: `This is turned off ${describeReason(context)}.`,
  };
}

/** Stored with every personal change, so that undo can tell which account the change was made on. */
export async function getServiceAccountSid() {
  const { serviceAccount } = await getAccountContext();
  return serviceAccount?.sid ?? null;
}

/**
 * Undo runs as the account the change was made on, even while other personal features are off: it puts back
 * what was changed there. A portable copy shares one history between accounts, so check whose change it is.
 */
export async function getPersonalUndoBlock(recordedSid) {
  if (typeof recordedSid !== 'string' || !recordedSid) return null;
  const { serviceAccount } = await getAccountContext();
  if (serviceAccount?.sid === recordedSid) return null;
  return {
    ok: false,
    status: 403,
    code: serviceAccount ? 'different-account' : 'account-unknown',
    error: serviceAccount
      ? 'This change was made on a different Windows account, so undoing it here would change the wrong one. Open DGC_RigPulse from that account to undo it.'
      : 'DGC_RigPulse could not confirm which Windows account it is running as, so nothing was undone. Try again in a moment.',
  };
}
