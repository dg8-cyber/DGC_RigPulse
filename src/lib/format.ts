export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes <= 0) return '0 B';
  const safeDecimals = Number.isFinite(decimals) ? Math.max(0, Math.min(20, Math.trunc(decimals))) : 1;
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = Math.max(
    0,
    Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(k)))
  );
  let val = bytes / Math.pow(k, idx);
  while (idx < units.length - 1 && Number(val.toFixed(idx === 0 ? 0 : safeDecimals)) >= k) {
    idx += 1;
    val = bytes / Math.pow(k, idx);
  }
  return `${val.toFixed(idx === 0 ? 0 : safeDecimals)} ${units[idx]}`;
}

/** Amber below 20% free. Red below 10%, which is also where File Explorer turns the bar red. */
export function freeSpaceTone(freePct: number): 'emerald' | 'amber' | 'coral' {
  if (freePct < 10) return 'coral';
  return freePct < 20 ? 'amber' : 'emerald';
}

export function formatTransferRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) {
    return '—';
  }
  const safe = Math.max(0, bytesPerSec);
  if (safe < 1024) return '0.0 MB/s';
  const kb = safe / 1024;
  if (Math.round(kb) < 1024) return `${kb.toFixed(0)} KB/s`;
  const mb = safe / (1024 * 1024);
  if (Number(mb.toFixed(1)) < 1024) return `${mb.toFixed(1)} MB/s`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

export function formatBitrate(bitsPerSec: number | null | undefined): string {
  if (bitsPerSec === null || bitsPerSec === undefined || !Number.isFinite(bitsPerSec)) {
    return '—';
  }
  const safe = Math.max(0, bitsPerSec);
  if (safe < 1000) return '0.0 Mbps';
  const kbps = safe / 1000;
  if (Math.round(kbps) < 1000) return `${kbps.toFixed(0)} Kbps`;
  const mbps = safe / 1_000_000;
  if (Number(mbps.toFixed(1)) < 1000) return `${mbps.toFixed(1)} Mbps`;
  return `${(safe / 1_000_000_000).toFixed(2)} Gbps`;
}

export function formatLinkSpeed(bitsPerSec: number | null | undefined): string {
  if (bitsPerSec === null || bitsPerSec === undefined || !Number.isFinite(bitsPerSec) || bitsPerSec <= 0) {
    return '—';
  }
  if (bitsPerSec < 1000) {
    const bps = Math.round(bitsPerSec);
    if (bps < 1000) {
      return bps < 1 ? '< 1 bps' : `${bps} bps`;
    }
    return '1 Kbps';
  }
  const kbps = Math.round(bitsPerSec / 1000);
  if (kbps < 1000) {
    return `${kbps} Kbps`;
  }
  const mbps = Math.round(bitsPerSec / 1_000_000);
  if (mbps < 1000) {
    return `${mbps} Mbps`;
  }
  const gbps = bitsPerSec / 1_000_000_000;
  const roundedGbps = Number(gbps.toFixed(1));
  return `${Number.isInteger(roundedGbps) ? roundedGbps.toFixed(0) : roundedGbps.toFixed(1)} Gbps`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < -59) {
    const ahead = Math.abs(diffSec);
    if (ahead < 3600) return `in ${Math.ceil(ahead / 60)}m`;
    if (ahead < 86400) return `in ${Math.round(ahead / 3600)}h`;
    const aheadDays = Math.round(ahead / 86400);
    if (aheadDays < 30) return `in ${aheadDays}d`;
    return new Date(ms).toLocaleDateString();
  }
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}

/** "a", "a and b", or "a, b, and c". */
export function joinWords(words: string[]): string {
  if (words.length < 3) return words.join(' and ');
  return `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

export function safeHttpsUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
