import { describe, expect, it } from 'vitest';
import {
  numberToInputString,
  parseNumericInput,
  sanitizeNumericInput,
} from '../numberInput';

describe('sanitizeNumericInput', () => {
  it('allows empty string and basic digits/decimals', () => {
    expect(sanitizeNumericInput('')).toBe('');
    expect(sanitizeNumericInput('0')).toBe('0');
    expect(sanitizeNumericInput('0.')).toBe('0.');
    expect(sanitizeNumericInput('0.5')).toBe('0.5');
    expect(sanitizeNumericInput('.5')).toBe('.5');
  });

  it('strips unintended leading zeros while preserving valid decimals', () => {
    expect(sanitizeNumericInput('073')).toBe('73');
    expect(sanitizeNumericInput('0073')).toBe('73');
    expect(sanitizeNumericInput('00')).toBe('0');
    expect(sanitizeNumericInput('00.25')).toBe('0.25');
  });

  it('normalizes commas, strips invalid chars, and drops extra decimal points', () => {
    expect(sanitizeNumericInput('12.3.4')).toBe('12.34');
    expect(sanitizeNumericInput('12,5')).toBe('12.5');
    expect(sanitizeNumericInput('abc73g')).toBe('73');
  });

  it('supports disallowing decimals', () => {
    expect(sanitizeNumericInput('073.5', { allowDecimal: false })).toBe('735');
    expect(sanitizeNumericInput('', { allowDecimal: false })).toBe('');
  });
});

describe('parseNumericInput', () => {
  it('returns null for empty or incomplete dot inputs and negative/NaN', () => {
    expect(parseNumericInput('')).toBeNull();
    expect(parseNumericInput('   ')).toBeNull();
    expect(parseNumericInput('.')).toBeNull();
    expect(parseNumericInput('-5')).toBeNull();
  });

  it('parses valid non-negative numeric strings', () => {
    expect(parseNumericInput('0')).toBe(0);
    expect(parseNumericInput('73')).toBe(73);
    expect(parseNumericInput('.5')).toBe(0.5);
    expect(parseNumericInput(' 12.5 ')).toBe(12.5);
  });
});

describe('numberToInputString', () => {
  it('formats numbers and respects blankIfZero', () => {
    expect(numberToInputString(undefined)).toBe('');
    expect(numberToInputString(null)).toBe('');
    expect(numberToInputString(Number.NaN)).toBe('');
    expect(numberToInputString(0)).toBe('0');
    expect(numberToInputString(0, { blankIfZero: true })).toBe('');
    expect(numberToInputString(73, { blankIfZero: true })).toBe('73');
  });
});
