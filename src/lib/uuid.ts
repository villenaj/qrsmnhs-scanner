import * as ExpoCrypto from 'expo-crypto';

/** A random UUID v4: the runtime's crypto.randomUUID when there is one, else expo-crypto's. */
export function newClientId(): string {
  const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof webCrypto?.randomUUID === 'function') return webCrypto.randomUUID();
  return ExpoCrypto.randomUUID();
}
