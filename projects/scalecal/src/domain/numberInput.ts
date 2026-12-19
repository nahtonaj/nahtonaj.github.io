export function sanitizeNumericInput(
  raw: string,
  opts: { allowDecimal?: boolean } = {},
): string {
  const allowDecimal = opts.allowDecimal ?? true;
  let cleaned = raw.replace(/,/g, '.');
  cleaned = allowDecimal
    ? cleaned.replace(/[^0-9.]/g, '')
    : cleaned.replace(/[^0-9]/g, '');

  if (allowDecimal) {
    const firstDot = cleaned.indexOf('.');
    if (firstDot !== -1) {
      cleaned =
        cleaned.slice(0, firstDot + 1) +
        cleaned.slice(firstDot + 1).replace(/\./g, '');
    }
  }

  if (cleaned === '') return '';

  const dotIdx = cleaned.indexOf('.');
  if (dotIdx !== -1) {
    let intPart = cleaned.slice(0, dotIdx);
    const decPart = cleaned.slice(dotIdx + 1);
    if (intPart.length > 1) {
      intPart = intPart.replace(/^0+(?=\d)/, '');
    }
    return `${intPart}.${decPart}`;
  }

  return cleaned.length > 1 ? cleaned.replace(/^0+(?=\d)/, '') : cleaned;
}

export function parseNumericInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '.') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function numberToInputString(
  val: number | undefined | null,
  opts: { blankIfZero?: boolean } = {},
): string {
  if (val === undefined || val === null || !Number.isFinite(val)) return '';
  if (opts.blankIfZero && val === 0) return '';
  return String(val);
}
