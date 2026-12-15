import { describe, expect, it } from '@jest/globals';
import { cardLabel, looksLikeSchoolCard } from '../qr';

describe('looksLikeSchoolCard', () => {
  it.each([
    'SMNHS1:1234:0123456789abcdef',
    'SMNHS2:1234:2:0123456789abcdef',
    '  SMNHS2:1:1:ffffffffffffffff\n',
    'SMNHSL1:12:1:0123456789abcdef',
  ])('accepts %j', (code) => {
    expect(looksLikeSchoolCard(code)).toBe(true);
  });

  it.each([
    '',
    'https://example.com',
    '1234',
    'SMNHS3:1:abc',
    'smnhs1:1234:0123456789abcdef',
    'SMNHS1',
    'XSMNHS1:1:abc',
    'SMNHSL2:1:1:abc',
    'smnhsl1:1:1:abc',
  ])('rejects %j', (code) => {
    expect(looksLikeSchoolCard(code)).toBe(false);
  });
});

describe('cardLabel', () => {
  it('shows the number without the signature', () => {
    expect(cardLabel('SMNHS1:1234:0123456789abcdef')).toBe('Card 1234');
    expect(cardLabel('SMNHS2:77:3:0123456789abcdef')).toBe('Card 77');
    expect(cardLabel('SMNHSL1:12:1:0123456789abcdef')).toBe('Learner card 12');
    expect(cardLabel('hello')).toBe('Unrecognised code');
  });
});
