import { describe, expect, it } from 'vitest';
import { barcodesMatch, getBarcodeVariants, normalizeBarcode } from '../barcode';

describe('barcode helpers', () => {
  it('normalizes whitespace/hyphens and rejects placeholders or short values', () => {
    expect(normalizeBarcode('  099-988 877766  ')).toBe('099988877766');
    expect(normalizeBarcode('036632037718')).toBe('036632037718');
    expect(normalizeBarcode('')).toBeUndefined();
    expect(normalizeBarcode('   ')).toBeUndefined();
    expect(normalizeBarcode('unknown')).toBeUndefined();
    expect(normalizeBarcode('N/A')).toBeUndefined();
    expect(normalizeBarcode('none')).toBeUndefined();
    expect(normalizeBarcode('null')).toBeUndefined();
    expect(normalizeBarcode('-')).toBeUndefined();
    expect(normalizeBarcode('123')).toBeUndefined();
    expect(normalizeBarcode(undefined)).toBeUndefined();
  });

  it('generates leading-zero GTIN/UPC-A/EAN-13 variants', () => {
    expect(getBarcodeVariants('099988877766')).toEqual(['099988877766', '0099988877766']);
    expect(getBarcodeVariants('0099988877766')).toEqual(['0099988877766', '099988877766']);
    expect(getBarcodeVariants('00099988877766')).toEqual([
      '00099988877766',
      '0099988877766',
      '099988877766',
    ]);
    expect(getBarcodeVariants('01234567890123')).toEqual(['01234567890123', '1234567890123']);
    expect(getBarcodeVariants('3017620422003')).toEqual(['3017620422003']);
    expect(getBarcodeVariants('unknown')).toEqual([]);
  });

  it('matches UPC-A, EAN-13, GTIN-14, and formatted barcodes', () => {
    expect(barcodesMatch('099988877766', '0099988877766')).toBe(true);
    expect(barcodesMatch('099-988-877-766', '00 99988877766')).toBe(true);
    expect(barcodesMatch('00099988877766', '099988877766')).toBe(true);
    expect(barcodesMatch('099988877766', '088877766655')).toBe(false);
    expect(barcodesMatch('unknown', 'unknown')).toBe(false);
    expect(barcodesMatch('12', '12')).toBe(false);
  });
});
