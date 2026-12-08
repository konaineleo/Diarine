import { DiaryCryptoError } from './errors.ts';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function getSubtleCrypto(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle || typeof cryptoObj.getRandomValues !== 'function') {
    throw new DiaryCryptoError(
      'UNSUPPORTED_CRYPTO',
      'Web Crypto API (crypto.subtle and getRandomValues) is unavailable.',
    );
  }
  return cryptoObj.subtle;
}

export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0 || length > 65536) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Invalid random byte length requested.');
  }
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new DiaryCryptoError(
      'UNSUPPORTED_CRYPTO',
      'Cryptographically secure random generator is unavailable.',
    );
  }
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

/**
 * Zeroizes mutable byte buffers in memory after sensitive operations complete.
 * Safely skips detached or inaccessible ArrayBuffers (for example, buffers whose
 * ownership was transferred to a Web Worker via postMessage).
 */
export function wipeBytes(...buffers: Array<Uint8Array | null | undefined>): void {
  for (const buf of buffers) {
    if (!buf) continue;
    const backing = buf.buffer as (ArrayBufferLike & { detached?: boolean }) | undefined;
    if (backing?.detached === true) {
      continue;
    }
    if (buf.byteLength === 0 && backing && backing.byteLength === 0) {
      continue;
    }
    try {
      buf.fill(0);
    } catch {
      // Best-effort zeroization: ignore detached or out-of-bounds buffer errors.
    }
  }
}

export function utf8ToBytes(value: string): Uint8Array {
  if (typeof value !== 'string') {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Expected string input for UTF-8 encoding.');
  }
  return textEncoder.encode(value);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  try {
    return textDecoder.decode(bytes);
  } catch (err) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Invalid UTF-8 byte sequence.', { cause: err });
  }
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Expected Uint8Array for base64url encoding.');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

export function base64UrlToBytes(encoded: string): Uint8Array {
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Invalid empty base64url string.');
  }
  if (!BASE64URL_REGEX.test(encoded) || encoded.length % 4 === 1) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Malformed base64url string.');
  }
  const paddedLength = encoded.length + ((4 - (encoded.length % 4)) % 4);
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(paddedLength, '=');
  try {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch (err) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Unable to decode base64url data.', {
      cause: err,
    });
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}
