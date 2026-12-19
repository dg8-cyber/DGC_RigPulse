export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.max(
    0,
    Math.min(units.length - 1, Math.floor(Math.log(Math.abs(bytes)) / Math.log(k)))
  );
  const val = bytes / Math.pow(k, idx);
  return `${val.toFixed(idx === 0 ? 0 : decimals)} ${units[idx]}`;
}

export function formatTransferRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || !Number.isFinite(bytesPerSec)) {
    return '—';
  }
  const safe = Math.max(0, bytesPerSec);
  if (safe < 1024) return '0.0 MB/s';
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(0)} KB/s`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB/s`;
}

export function formatBitrate(bitsPerSec: number | null | undefined): string {
  if (bitsPerSec === null || bitsPerSec === undefined || !Number.isFinite(bitsPerSec)) {
    return '—';
  }
  const safe = Math.max(0, bitsPerSec);
  if (safe < 1000) return '0.0 Mbps';
  if (safe < 1_000_000) return `${(safe / 1000).toFixed(0)} Kbps`;
  if (safe < 1_000_000_000) return `${(safe / 1_000_000).toFixed(1)} Mbps`;
  return `${(safe / 1_000_000_000).toFixed(2)} Gbps`;
}

export function formatLinkSpeed(bitsPerSec: number | null | undefined): string {
  if (bitsPerSec === null || bitsPerSec === undefined || !Number.isFinite(bitsPerSec) || bitsPerSec <= 0) {
    return '—';
  }
  if (bitsPerSec >= 1_000_000_000) {
    const gbps = bitsPerSec / 1_000_000_000;
    return `${Number.isInteger(gbps) ? gbps.toFixed(0) : gbps.toFixed(1)} Gbps`;
  }
  if (bitsPerSec >= 1_000_000) {
    return `${Math.round(bitsPerSec / 1_000_000)} Mbps`;
  }
  return `${Math.round(bitsPerSec / 1000)} Kbps`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString();
}
