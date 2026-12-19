const PLACEHOLDER_BARCODES = new Set([
  'unknown',
  'none',
  'n/a',
  'na',
  'null',
  'undefined',
  '-',
]);

/**
 * Normalizes a barcode string by trimming, rejecting placeholders, stripping
 * whitespace/hyphens, and requiring at least 4 characters.
 */
export function normalizeBarcode(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (PLACEHOLDER_BARCODES.has(trimmed.toLowerCase())) return undefined;
  const cleaned = trimmed.replace(/[\s-]+/g, '');
  if (cleaned.length < 4) return undefined;
  if (PLACEHOLDER_BARCODES.has(cleaned.toLowerCase())) return undefined;
  return cleaned;
}

/**
 * Returns deduplicated barcode lookup variants covering standard GTIN
 * leading-zero equivalence (12-digit UPC-A <-> 13-digit EAN-13 <-> 14-digit GTIN-14).
 */
export function getBarcodeVariants(raw?: string): string[] {
  const norm = normalizeBarcode(raw);
  if (!norm) return [];

  const variants = new Set<string>([norm]);
  if (/^\d+$/.test(norm)) {
    if (norm.length === 12) {
      variants.add(`0${norm}`);
    } else if (norm.length === 13 && norm.startsWith('0')) {
      variants.add(norm.slice(1));
    } else if (norm.length === 14 && norm.startsWith('0')) {
      variants.add(norm.slice(1));
      if (norm.startsWith('00')) {
        variants.add(norm.slice(2));
      }
    }
  }
  return Array.from(variants);
}

/**
 * Returns true when two barcode strings match directly or via leading-zero
 * GTIN/UPC-A/EAN-13 equivalence.
 */
export function barcodesMatch(a?: string, b?: string): boolean {
  const varsA = getBarcodeVariants(a);
  if (varsA.length === 0) return false;
  const setB = new Set(getBarcodeVariants(b));
  if (setB.size === 0) return false;
  return varsA.some((v) => setB.has(v));
}
