// What the app can check about a QR code without the server. The signature is
// only verifiable on the server, so offline we just make sure it looks like one
// of our cards (SMNHS1:<id>:<sig> or SMNHS2:<id>:<version>:<sig>).

export const NOT_A_CARD_MESSAGE = 'Not an SMNHS employee card';

export function looksLikeEmployeeCard(code: string): boolean {
  const text = code.trim();
  return text.startsWith('SMNHS1:') || text.startsWith('SMNHS2:');
}

/** A short, human-readable label for a card without its signature, e.g. "Card 1234". */
export function cardLabel(code: string): string {
  const parts = code.trim().split(':');
  if ((parts[0] === 'SMNHS1' || parts[0] === 'SMNHS2') && parts[1]) return `Card ${parts[1]}`;
  return 'Unrecognised code';
}
