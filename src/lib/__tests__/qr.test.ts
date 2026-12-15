import { describe, expect, it } from '@jest/globals';
import { cardLabel, looksLikeEmployeeCard } from '../qr';

describe('looksLikeEmployeeCard', () => {
  it.each([
    'SMNHS1:1234:0123456789abcdef',
    'SMNHS2:1234:2:0123456789abcdef',
    '  SMNHS2:1:1:ffffffffffffffff\n',
  ])('accepts %j', (code) => {
    expect(looksLikeEmployeeCard(code)).toBe(true);
  });

  it.each([
    '',
    'https://example.com',
    '1234',
    'SMNHS3:1:abc',
    'smnhs1:1234:0123456789abcdef',
    'SMNHS1',
    'XSMNHS1:1:abc',
  ])('rejects %j', (code) => {
    expect(looksLikeEmployeeCard(code)).toBe(false);
  });
});

describe('cardLabel', () => {
  it('shows the number without the signature', () => {
    expect(cardLabel('SMNHS1:1234:0123456789abcdef')).toBe('Card 1234');
    expect(cardLabel('SMNHS2:77:3:0123456789abcdef')).toBe('Card 77');
    expect(cardLabel('hello')).toBe('Unrecognised code');
  });
});
