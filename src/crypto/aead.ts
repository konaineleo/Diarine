import { canonicalizeJcsBytes } from './canonical.ts';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToUtf8,
  getSubtleCrypto,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import type { EncryptedEnvelope } from './types.ts';

export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;
export const AES_GCM_KEY_BYTES = 32;

/**
 * Imports raw 256-bit key material as a non-extractable Web Crypto AES-256-GCM key.
 */
export async function importAes256GcmKey(
  rawKeyBytes: Uint8Array,
  usages: KeyUsage[] = ['encrypt', 'decrypt'],
): Promise<CryptoKey> {
  if (!(rawKeyBytes instanceof Uint8Array) || rawKeyBytes.byteLength !== AES_GCM_KEY_BYTES) {
    throw new DiaryCryptoError('INVALID_KEY', 'AES-256-GCM key must be exactly 32 bytes.');
  }
  const subtle = getSubtleCrypto();
  return await subtle.importKey(
    'raw',
    toArrayBuffer(rawKeyBytes),
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

function validateAesGcmKey(key: CryptoKey): void {
  if (!key || key.algorithm?.name !== 'AES-GCM') {
    throw new DiaryCryptoError('INVALID_KEY', 'Expected a Web Crypto AES-GCM CryptoKey.');
  }
}

export function generateAesGcmIv(): Uint8Array {
  return randomBytes(AES_GCM_IV_BYTES);
}

/**
 * Encrypts binary plaintext with AES-256-GCM, a unique random 96-bit IV,
 * and canonical RFC 8785 JCS-serialized AAD.
 */
export async function encryptBytesWithAad(params: {
  key: CryptoKey;
  plaintext: Uint8Array;
  aad: unknown;
}): Promise<EncryptedEnvelope> {
  validateAesGcmKey(params.key);
  if (!(params.plaintext instanceof Uint8Array)) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Plaintext must be a Uint8Array.');
  }

  const subtle = getSubtleCrypto();
  const iv = generateAesGcmIv();
  const aadBytes = canonicalizeJcsBytes(params.aad);

  const encrypted = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: AES_GCM_TAG_BYTES * 8,
    },
    params.key,
    toArrayBuffer(params.plaintext),
  );

  return {
    v: 1,
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM envelope against canonical JCS AAD.
 * Fails closed on any ciphertext, IV, or AAD mismatch.
 */
export async function decryptBytesWithAad(params: {
  key: CryptoKey;
  envelope: EncryptedEnvelope;
  aad: unknown;
}): Promise<Uint8Array> {
  validateAesGcmKey(params.key);
  if (!params.envelope || params.envelope.v !== 1) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Unsupported encrypted envelope version.');
  }

  const iv = base64UrlToBytes(params.envelope.iv);
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'AES-GCM IV must be exactly 12 bytes.');
  }

  const ciphertext = base64UrlToBytes(params.envelope.ciphertext);
  if (ciphertext.byteLength < AES_GCM_TAG_BYTES) {
    throw new DiaryCryptoError(
      'DECRYPTION_FAILED',
      'Ciphertext is shorter than the authentication tag.',
    );
  }

  const subtle = getSubtleCrypto();
  const aadBytes = canonicalizeJcsBytes(params.aad);

  try {
    const decrypted = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aadBytes),
        tagLength: AES_GCM_TAG_BYTES * 8,
      },
      params.key,
      toArrayBuffer(ciphertext),
    );
    return new Uint8Array(decrypted);
  } catch (err) {
    throw new DiaryCryptoError('DECRYPTION_FAILED', 'Authenticated decryption failed.', {
      cause: err,
    });
  }
}

export async function encryptJsonWithAad(params: {
  key: CryptoKey;
  value: unknown;
  aad: unknown;
}): Promise<EncryptedEnvelope> {
  const encoded = utf8ToBytes(JSON.stringify(params.value));
  return await encryptBytesWithAad({
    key: params.key,
    plaintext: encoded,
    aad: params.aad,
  });
}

export async function decryptJsonWithAad<T>(params: {
  key: CryptoKey;
  envelope: EncryptedEnvelope;
  aad: unknown;
}): Promise<T> {
  const bytes = await decryptBytesWithAad(params);
  try {
    return JSON.parse(bytesToUtf8(bytes)) as T;
  } catch (err) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Decrypted payload is not valid JSON.', {
      cause: err,
    });
  }
}
