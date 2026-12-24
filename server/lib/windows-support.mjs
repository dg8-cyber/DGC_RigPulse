/**
 * Says whether this Windows still gets security fixes: until when Microsoft makes them, and how old the
 * last installed ones are. The dates are Microsoft's, as of 23 December 2026:
 * https://learn.microsoft.com/en-us/windows/release-health/supported-versions-windows-client
 * https://learn.microsoft.com/en-us/lifecycle/products/windows-11-home-and-pro
 * https://www.microsoft.com/en-us/windows/extended-security-updates
 */

/** The day of the last fixes. Every new version of Windows needs a line. Without one, only their age counts. */
const LAST_DAYS = {
  28000: { homePro: '2028-03-14', enterprise: '2029-03-13' }, // Windows 11 26H1
  26300: { homePro: '2028-10-10', enterprise: '2029-10-09' }, // Windows 11 26H2
  26200: { homePro: '2027-10-12', enterprise: '2028-10-10' }, // Windows 11 25H2
  26100: { homePro: '2026-10-13', enterprise: '2027-10-12', ltsc: '2029-10-09', iotLtsc: '2034-10-10' }, // Windows 11 24H2
  22631: { homePro: '2025-11-11', enterprise: '2026-11-10' }, // Windows 11 23H2
  22621: { homePro: '2024-10-08', enterprise: '2025-10-14' }, // Windows 11 22H2
  22000: { homePro: '2023-10-10', enterprise: '2024-10-08' }, // Windows 11 21H2
  19044: { ltsc: '2027-01-12', iotLtsc: '2032-01-13' }, // Windows 10 LTSC 2021
  17763: { ltsc: '2029-01-09', iotLtsc: '2029-01-09' }, // Windows 10 LTSC 2019
  14393: { ltsc: '2026-10-13', iotLtsc: '2026-10-13' }, // Windows 10 LTSB 2016
};
const FIRST_WINDOWS_11 = 22_000;

/** By this day, all other versions of Windows 10 had ended. */
const WINDOWS_10_LAST_DAY = '2025-10-14';
/** Since then, only PCs with 22H2 that are enrolled in Extended Security Updates get fixes. */
const EXTENDED_BUILD = 19_045;
const EXTENDED_LAST_DAYS = { homePro: '2027-10-12', enterprise: '2028-10-10' };
/** The last revision of 22H2 that every PC got. */
const LAST_FREE_REVISION = 6466;

const DAY_MS = 86_400_000;
const ENDS_SOON_DAYS = 60;
/** New fixes come every month, so at least one month is missing by then. */
const OLD_DAYS = 60;
/** At work, two months of fixes can come as "hotpatches", and they may not show up as a monthly update. */
const OLD_DAYS_AT_WORK = 120;
/** Half a year without fixes is as bad as a Windows that no longer gets any. */
const OUTDATED_DAYS = 180;

const formatDay = (date, timeZone) =>
  new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone });
const formatLastDay = (day) => formatDay(day, 'UTC');

/** Microsoft's dates differ by edition. Null for Windows Server, and for editions that it doesn't list. */
function findEditionGroup(edition) {
  if (/^(Core|Professional|Cloud)/.test(edition)) return 'homePro';
  if (/^IoTEnterpriseS/.test(edition)) return 'iotLtsc';
  if (/^EnterpriseS(N|Eval|NEval)?$/.test(edition)) return 'ltsc';
  if (/^(IoT)?(Enterprise|Education)/.test(edition)) return 'enterprise';
  return null;
}

/** Works out what the check needs to know. `enrolled` is only there for a Windows 10 that has ended. */
function examine({ build, revision, edition, release, extended, lastFixesAt }, now) {
  const group = findEditionGroup(edition);
  const isLtsc = group === 'ltsc' || group === 'iotLtsc';
  const isWindows10 = build > 0 && build < FIRST_WINDOWS_11;
  const fixesAt = Date.parse(lastFixesAt);
  const ageDays = fixesAt > 0 ? Math.max(0, Math.floor((now - fixesAt) / DAY_MS)) : null;
  const isOld = ageDays > (group === 'homePro' ? OLD_DAYS : OLD_DAYS_AT_WORK);

  let lastDay = LAST_DAYS[build]?.[group] ?? null;
  let enrolled;
  if (!lastDay && group && isWindows10) {
    // Microsoft doesn't explain these values. Enrolled PCs have a 3 or a 5 at home, and a 1 at work.
    const atWork = Boolean(extended?.work?.includes(1));
    const gotNewFixes = revision > LAST_FREE_REVISION && ageDays !== null && !isOld;
    enrolled = build === EXTENDED_BUILD && (atWork || [3, 5].includes(extended?.home) || gotNewFixes);
    lastDay = enrolled ? EXTENDED_LAST_DAYS[atWork ? 'enterprise' : group] : WINDOWS_10_LAST_DAY;
  }

  const version = ['Windows', isWindows10 ? 10 : 11, isLtsc && 'LTSC', release].filter(Boolean).join(' ');
  return {
    group,
    isLtsc,
    version,
    support: enrolled === undefined ? `Support for ${version}` : `${enrolled ? 'Extended support' : 'Support'} for Windows 10`,
    enrolled,
    canEnroll: build === EXTENDED_BUILD && enrolled === false && now < Date.parse(EXTENDED_LAST_DAYS[group]),
    lastDay,
    // The last day still counts
    daysLeft: lastDay ? (Date.parse(lastDay) + DAY_MS - now) / DAY_MS : Infinity,
    fixesAt,
    ageDays,
    isOld,
  };
}

/** What helps against the end of the fixes. `before` is there while it is still to come. */
function findWayOut({ group, isLtsc, enrolled, canEnroll }, before = '') {
  if (canEnroll && group === 'homePro') {
    return `Open Windows Update, install what it offers, and enroll in Extended Security Updates there. They run until ${formatLastDay(EXTENDED_LAST_DAYS.homePro)}. Or move to Windows 11 if this PC can run it.`;
  }
  if (canEnroll) {
    return 'Move to Windows 11 if this PC can run it, or ask your work or school about Extended Security Updates.';
  }
  if (enrolled !== undefined) return `Move to Windows 11${before} if this PC can run it.`;
  if (isLtsc) return `Move to a newer version of Windows${before}.`;
  return `Open Windows Update and install the newest version of Windows${before}. Your files and apps stay.`;
}

function judge(pc) {
  const { version, support, lastDay, daysLeft, fixesAt, ageDays, isOld } = pc;
  if (daysLeft <= 0) {
    return {
      status: 'off',
      headline: 'Windows no longer gets security fixes',
      reason: `${support} ended on ${formatLastDay(lastDay)}.`,
      advice: findWayOut(pc),
    };
  }
  if (isOld) {
    return {
      status: ageDays > OUTDATED_DAYS ? 'off' : 'attention',
      headline: `Windows has had no security fixes for ${ageDays} days`,
      reason: 'Microsoft makes new ones every month.',
      advice: 'Open Windows Update and install what it offers. If updates are paused, resume them.',
    };
  }
  if (daysLeft <= ENDS_SOON_DAYS) {
    return {
      status: 'attention',
      headline: 'Windows soon gets no more security fixes',
      reason: `${support} ends on ${formatLastDay(lastDay)}.`,
      advice: findWayOut(pc, ' before then'),
    };
  }
  if (ageDays === null) {
    return {
      status: 'unknown',
      headline: 'Could not read when the last security fixes were installed',
      reason: 'Windows gave no answer.',
      advice: 'Open Windows Update to see whether this PC gets new ones.',
    };
  }
  return {
    status: 'protected',
    headline: 'Windows is getting its security fixes',
    reason: `The last ones were installed on ${formatDay(fixesAt)}.`,
    advice: lastDay
      ? `Microsoft makes new ones for ${version} until ${formatLastDay(lastDay)}.`
      : "RigPulse doesn't know yet until when Microsoft makes new ones for this version of Windows.",
  };
}

/** The check for the Security Checkup. `reason` is the part of its explanation that the Overview shows, too. */
export function checkSecurityUpdates(windows, now = Date.now()) {
  const pc = examine(windows ?? {}, now);
  const { status, headline, reason, advice } = judge(pc);
  const { version, enrolled, canEnroll, lastDay, daysLeft, ageDays, isOld } = pc;

  const badges = [];
  if (lastDay) {
    badges.push({ label: version, tone: daysLeft <= 0 ? 'danger' : daysLeft <= ENDS_SOON_DAYS ? 'warn' : 'ok' });
  }
  if (enrolled || canEnroll) {
    badges.push({ label: `Extended Updates: ${enrolled ? 'On' : 'Off'}`, tone: enrolled ? 'ok' : 'danger' });
  }
  if (ageDays !== null) {
    badges.push({
      label: ageDays === 0 ? 'Last Fixes: Today' : `Last Fixes: ${ageDays}d ago`,
      tone: ageDays > OUTDATED_DAYS ? 'danger' : isOld ? 'warn' : 'ok',
    });
  }

  return {
    id: 'security-updates',
    title: 'Windows Security Updates',
    status,
    headline,
    reason,
    explanation: `${reason} ${advice}`,
    whyItMatters: 'Closes security holes before attackers can use them.',
    settingId: 'windows-update',
    actionLabel: 'Open Windows Update',
    badges,
  };
}
