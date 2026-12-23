// Names that the makers of a PC's parts write into its firmware. Many leave a blank to fill in.

const PLACEHOLDER_RE =
  /^(?:unknown|undefined|not\s+specified|none|n\/a|default\s+string|to\s+be\s+filled\s+by\s+o\.?e\.?m\.?|system\s+manufacturer|0+)$/i;

export function cleanSmbiosValue(value) {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned || PLACEHOLDER_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}
