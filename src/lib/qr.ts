// What the app can check about a QR code without the server. The signature is
// only verifiable on the server, so offline we just make sure it looks like one
// of our cards: employees use SMNHS1:<id>:<sig> or SMNHS2:<id>:<version>:<sig>,
// learners use SMNHSL1:<id>:<version>:<sig>.

export const NOT_A_CARD_MESSAGE = 'Not an SMNHS ID card';

const EMPLOYEE_PREFIXES = ['SMNHS1', 'SMNHS2'];
const LEARNER_PREFIX = 'SMNHSL1';

export function looksLikeSchoolCard(code: string): boolean {
  const prefix = code.trim().split(':')[0];
  return (
    code.trim().includes(':') && (EMPLOYEE_PREFIXES.includes(prefix) || prefix === LEARNER_PREFIX)
  );
}

/** A short, human-readable label for a card without its signature, e.g. "Card 1234". */
export function cardLabel(code: string): string {
  const parts = code.trim().split(':');
  if (!parts[1]) return 'Unrecognised code';
  if (EMPLOYEE_PREFIXES.includes(parts[0])) return `Card ${parts[1]}`;
  if (parts[0] === LEARNER_PREFIX) return `Learner card ${parts[1]}`;
  return 'Unrecognised code';
}
