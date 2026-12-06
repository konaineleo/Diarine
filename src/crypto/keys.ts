import {
  bytesToHex,
  getSubtleCrypto,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
  wipeBytes,
} from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import type { DmkSessionKeys, HkdfDomain } from './types.ts';

export const DMK_BYTE_LENGTH = 32;
export const RECOVERY_KEY_BYTE_LENGTH = 32;
export const DEFAULT_SALT_BYTE_LENGTH = 16;

// Unambiguous Crockford-style Base32 alphabet (no I, L, O, U confusion for human transcription)
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY_CHAR_TO_VAL = new Map<string, number>(
  Array.from(RECOVERY_ALPHABET).map((ch, idx) => [ch, idx]),
);

export const HKDF_INFO_PREFIX: Record<HkdfDomain, string> = {
  'record-encryption': 'diarine:record-encryption:v1',
  'tag-lookup': 'diarine:tag-lookup:v1',
  'translation-language': 'diarine:translation-language:v1',
  'source-integrity': 'diarine:translation-source-integrity:v1',
  'ed25519-seed': 'diarine:ed25519-seed:v1',
  'recovery-wrap': 'diarine:recovery-wrap:v1',
};

export function assertDmkBytes(dmk: Uint8Array): void {
  if (!(dmk instanceof Uint8Array) || dmk.byteLength !== DMK_BYTE_LENGTH) {
    throw new DiaryCryptoError('INVALID_KEY', 'Diary Master Key must be exactly 32 bytes.');
  }
}

export function assertPositiveEpoch(dmkEpoch: number): void {
  if (!Number.isSafeInteger(dmkEpoch) || dmkEpoch < 1) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'dmkEpoch must be a positive integer.');
  }
}

export function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'userId must be a non-empty string.');
  }
}

/**
 * Generates an independent random 256-bit Diary Master Key (DMK).
 */
export function generateDiaryMasterKey(): Uint8Array {
  return randomBytes(DMK_BYTE_LENGTH);
}

/**
 * Generates a cryptographically secure random 16+ byte salt.
 */
export function generateSalt(byteLength: number = DEFAULT_SALT_BYTE_LENGTH): Uint8Array {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 64) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Salt length must be between 16 and 64 bytes.');
  }
  return randomBytes(byteLength);
}

/**
 * Formats 256-bit recovery key bytes into grouped Base32 blocks (52 chars -> 13 groups of 4).
 */
export function formatRecoveryKey(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== RECOVERY_KEY_BYTE_LENGTH) {
    throw new DiaryCryptoError('INVALID_KEY', 'Recovery Key must be exactly 32 bytes.');
  }

  let bits = 0;
  let value = 0;
  let chars = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      chars += RECOVERY_ALPHABET[(value >>> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    chars += RECOVERY_ALPHABET[(value << (5 - bits)) & 0x1f];
  }

  const groups: string[] = [];
  for (let i = 0; i < chars.length; i += 4) {
    groups.push(chars.slice(i, i + 4));
  }
  return groups.join('-');
}

/**
 * Parses a formatted Recovery Key back into its exact 32 raw bytes.
 */
export function parseRecoveryKey(formatted: string): Uint8Array {
  if (typeof formatted !== 'string') {
    throw new DiaryCryptoError('INVALID_KEY', 'Recovery Key must be a string.');
  }

  const cleaned = formatted.trim().toUpperCase().replace(/[\s-]+/g, '');
  // 256 bits -> ceil(256 / 5) = 52 Base32 characters
  if (cleaned.length !== 52) {
    throw new DiaryCryptoError('INVALID_KEY', 'Recovery Key format or length is invalid.');
  }

  let bits = 0;
  let value = 0;
  const out = new Uint8Array(RECOVERY_KEY_BYTE_LENGTH);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 1) {
    const mapped = RECOVERY_CHAR_TO_VAL.get(cleaned[i]);
    if (mapped === undefined) {
      throw new DiaryCryptoError('INVALID_KEY', 'Recovery Key contains invalid characters.');
    }
    value = (value << 5) | mapped;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      if (outIdx < RECOVERY_KEY_BYTE_LENGTH) {
        out[outIdx] = (value >>> bits) & 0xff;
        outIdx += 1;
      }
    }
  }

  // Last 4 trailing padding bits of 52*5=260 vs 256 must be 0
  if (bits !== 4 || (value & 0x0f) !== 0 || outIdx !== RECOVERY_KEY_BYTE_LENGTH) {
    wipeBytes(out);
    throw new DiaryCryptoError('INVALID_KEY', 'Recovery Key checksum padding bits are invalid.');
  }

  return out;
}

/**
 * Generates an independent random 256-bit Recovery Key and its printable encoding.
 */
export function generateRecoveryKey(): { bytes: Uint8Array; formatted: string } {
  const bytes = randomBytes(RECOVERY_KEY_BYTE_LENGTH);
  return {
    bytes,
    formatted: formatRecoveryKey(bytes),
  };
}

function buildDomainInfo(domain: HkdfDomain, userId: string, dmkEpoch?: number): Uint8Array {
  assertUserId(userId);
  const base = `${HKDF_INFO_PREFIX[domain]}:${userId}`;
  if (dmkEpoch !== undefined) {
    assertPositiveEpoch(dmkEpoch);
    return utf8ToBytes(`${base}:epoch:${dmkEpoch}`);
  }
  return utf8ToBytes(base);
}

/**
 * Derives raw 32-byte HKDF-SHA256 output with strict domain separation.
 * Primarily used internally for deterministic subkeys such as Ed25519 seeds and recovery KEKs.
 */
export async function deriveHkdfBits(params: {
  ikm: Uint8Array;
  salt: Uint8Array;
  domain: HkdfDomain;
  userId: string;
  dmkEpoch?: number;
  lengthBytes?: number;
}): Promise<Uint8Array> {
  if (!(params.ikm instanceof Uint8Array) || params.ikm.byteLength !== 32) {
    throw new DiaryCryptoError('INVALID_KEY', 'HKDF input key material must be 32 bytes.');
  }
  if (!(params.salt instanceof Uint8Array) || params.salt.byteLength < 16) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'HKDF salt must be at least 16 bytes.');
  }
  const lengthBytes = params.lengthBytes ?? 32;
  if (!Number.isInteger(lengthBytes) || lengthBytes < 16 || lengthBytes > 64) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'HKDF output length must be 16..64 bytes.');
  }

  const subtle = getSubtleCrypto();
  const baseKey = await subtle.importKey('raw', toArrayBuffer(params.ikm), 'HKDF', false, [
    'deriveBits',
  ]);
  const info = buildDomainInfo(params.domain, params.userId, params.dmkEpoch);
  const derived = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(params.salt),
      info: toArrayBuffer(info),
    },
    baseKey,
    lengthBytes * 8,
  );
  return new Uint8Array(derived);
}

/**
 * Derives a non-extractable Web Crypto subkey (AES-256-GCM or HMAC-SHA256)
 * from raw DMK bytes using HKDF-SHA256 with strict domain separation.
 */
export async function deriveDomainCryptoKey(params: {
  dmk: Uint8Array;
  domain: Exclude<HkdfDomain, 'ed25519-seed' | 'recovery-wrap'>;
  userId: string;
  dmkEpoch: number;
  contextSalt?: Uint8Array;
}): Promise<CryptoKey> {
  assertDmkBytes(params.dmk);
  assertUserId(params.userId);
  assertPositiveEpoch(params.dmkEpoch);

  const subtle = getSubtleCrypto();
  const baseHkdfKey = await subtle.importKey('raw', toArrayBuffer(params.dmk), 'HKDF', false, [
    'deriveKey',
  ]);

  const saltBytes = params.contextSalt ?? utf8ToBytes(`diarine-salt:${params.userId}`);
  const infoBytes = buildDomainInfo(params.domain, params.userId, params.dmkEpoch);

  const isHmac = params.domain === 'tag-lookup' || params.domain === 'source-integrity';
  if (isHmac) {
    return await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: toArrayBuffer(saltBytes),
        info: toArrayBuffer(infoBytes),
      },
      baseHkdfKey,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign', 'verify'],
    );
  }

  return await subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(saltBytes),
      info: toArrayBuffer(infoBytes),
    },
    baseHkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Imports DMK into an in-memory session holding only non-extractable Web Crypto handles
 * derived across Diarine's distinct domains. Caller's DMK buffer should be wiped after call.
 */
export async function createDmkSessionKeys(
  dmk: Uint8Array,
  userId: string,
  dmkEpoch: number,
): Promise<DmkSessionKeys> {
  assertDmkBytes(dmk);
  assertUserId(userId);
  assertPositiveEpoch(dmkEpoch);

  const [recordKey, tagLookupHmacKey, translationLangKey, sourceIntegrityHmacKey] =
    await Promise.all([
      deriveDomainCryptoKey({ dmk, domain: 'record-encryption', userId, dmkEpoch }),
      deriveDomainCryptoKey({ dmk, domain: 'tag-lookup', userId, dmkEpoch }),
      deriveDomainCryptoKey({ dmk, domain: 'translation-language', userId, dmkEpoch }),
      deriveDomainCryptoKey({ dmk, domain: 'source-integrity', userId, dmkEpoch }),
    ]);

  let cleared = false;
  let recordRef: CryptoKey | null = recordKey;
  let tagRef: CryptoKey | null = tagLookupHmacKey;
  let langRef: CryptoKey | null = translationLangKey;
  let sourceRef: CryptoKey | null = sourceIntegrityHmacKey;

  const ensureActive = <T>(val: T | null): T => {
    if (cleared || val === null) {
      throw new DiaryCryptoError('INVALID_KEY', 'Diary session keys have been cleared.');
    }
    return val;
  };

  return {
    userId,
    dmkEpoch,
    get recordKey() {
      return ensureActive(recordRef);
    },
    get tagLookupHmacKey() {
      return ensureActive(tagRef);
    },
    get translationLangKey() {
      return ensureActive(langRef);
    },
    get sourceIntegrityHmacKey() {
      return ensureActive(sourceRef);
    },
    clear: () => {
      cleared = true;
      recordRef = null;
      tagRef = null;
      langRef = null;
      sourceRef = null;
    },
    isCleared: () => cleared,
  };
}

export function normalizeSourceTextForIntegrity(text: string): string {
  return text.trim().replace(/\r\n/g, '\n');
}

/**
 * Computes domain-separated HKDF-HMAC-SHA256 digest of normalized entry source text
 * for encrypted translation integrity tracking.
 */
export async function computeTranslationSourceIntegrityHmac(
  hmacKey: CryptoKey,
  sourceText: string,
): Promise<string> {
  if (!hmacKey) {
    throw new DiaryCryptoError('INVALID_KEY', 'Source integrity HMAC key is required.');
  }
  const subtle = getSubtleCrypto();
  const normalized = normalizeSourceTextForIntegrity(sourceText);
  const input = utf8ToBytes(`diarine:entry-translation-source:v1:${normalized}`);
  const mac = await subtle.sign('HMAC', hmacKey, toArrayBuffer(input));
  return `v1:${bytesToHex(new Uint8Array(mac))}`;
}

/**
 * Computes blind-index HMAC-SHA256 lookup token for normalized private tag names.
 */
export async function computePrivateTagLookupHmac(
  tagLookupHmacKey: CryptoKey,
  tagName: string,
): Promise<string> {
  if (!tagLookupHmacKey) {
    throw new DiaryCryptoError('INVALID_KEY', 'Tag lookup HMAC key is required.');
  }
  const normalized = tagName.trim().toLowerCase();
  if (normalized.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Tag name cannot be empty.');
  }
  const subtle = getSubtleCrypto();
  const input = utf8ToBytes(`diarine:tag-name:v1:${normalized}`);
  const mac = await subtle.sign('HMAC', tagLookupHmacKey, toArrayBuffer(input));
  return `t1:${bytesToHex(new Uint8Array(mac))}`;
}
