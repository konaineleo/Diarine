import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  computePrivateTagLookupHmac,
  computeTranslationSourceIntegrityHmac,
  constantTimeEqual,
  createDmkSessionKeys,
  decryptBytesWithAad,
  deriveDomainCryptoKey,
  deriveHkdfBits,
  encryptBytesWithAad,
  formatRecoveryKey,
  generateDiaryMasterKey,
  generateRecoveryKey,
  generateSalt,
  parseRecoveryKey,
  toArrayBuffer,
  utf8ToBytes,
} from '../../src/crypto/index.ts';

describe('Key generation & Recovery Key encoding', () => {
  it('generates 256-bit independent DMKs and Recovery Keys with lossless Base32 round-trip', () => {
    const dmk1 = generateDiaryMasterKey();
    const dmk2 = generateDiaryMasterKey();
    expect(dmk1.byteLength).toBe(32);
    expect(dmk2.byteLength).toBe(32);
    expect(constantTimeEqual(dmk1, dmk2)).toBe(false);

    const rk = generateRecoveryKey();
    expect(rk.bytes.byteLength).toBe(32);
    expect(rk.formatted).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){12}$/);

    // Tolerates whitespace and lowercase input
    const parsed = parseRecoveryKey(`  ${rk.formatted.toLowerCase().replace(/-/g, ' ')}  `);
    expect(constantTimeEqual(parsed, rk.bytes)).toBe(true);

    // Rejects wrong length or ambiguous chars
    expect(() => parseRecoveryKey('ABCD-EFGH')).toThrowError();
    expect(() => formatRecoveryKey(new Uint8Array(16))).toThrowError();
  });
});

describe('HKDF-SHA256 strict domain separation & session lifecycle', () => {
  it('derives distinct subkeys across all HKDF domains, users, and epochs', async () => {
    const dmk = generateDiaryMasterKey();
    const salt = generateSalt(16);

    const recBits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'record-encryption',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const tagBits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'tag-lookup',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const langBits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'translation-language',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const integrityBits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'source-integrity',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const userBBits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'record-encryption',
      userId: 'user-b',
      dmkEpoch: 1,
    });
    const epoch2Bits = await deriveHkdfBits({
      ikm: dmk,
      salt,
      domain: 'record-encryption',
      userId: 'user-a',
      dmkEpoch: 2,
    });

    const hexes = new Set(
      [recBits, tagBits, langBits, integrityBits, userBBits, epoch2Bits].map(bytesToHex),
    );
    expect(hexes.size).toBe(6);

    // Verify CryptoKeys from different domains cannot decrypt each other's envelopes
    const recordKey = await deriveDomainCryptoKey({
      dmk,
      domain: 'record-encryption',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const translationLangKey = await deriveDomainCryptoKey({
      dmk,
      domain: 'translation-language',
      userId: 'user-a',
      dmkEpoch: 1,
    });
    const env = await encryptBytesWithAad({
      key: recordKey,
      plaintext: utf8ToBytes('record domain data'),
      aad: { d: 1 },
    });
    await expect(
      decryptBytesWithAad({
        key: translationLangKey,
        envelope: env,
        aad: { d: 1 },
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
  });

  it('produces domain-separated HMACs for source integrity and tag lookup, and clears session keys', async () => {
    const dmk = generateDiaryMasterKey();
    const session = await createDmkSessionKeys(dmk, 'user-123', 1);

    // Keys must be non-extractable
    expect(session.recordKey.extractable).toBe(false);
    expect(session.tagLookupHmacKey.extractable).toBe(false);
    expect(session.translationLangKey.extractable).toBe(false);
    expect(session.sourceIntegrityHmacKey.extractable).toBe(false);

    const h1 = await computeTranslationSourceIntegrityHmac(
      session.sourceIntegrityHmacKey,
      '  Hello\r\nWorld  ',
    );
    const h2 = await computeTranslationSourceIntegrityHmac(
      session.sourceIntegrityHmacKey,
      'Hello\nWorld',
    );
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^v1:[0-9a-f]{64}$/);

    // Must never expose unsalted raw SHA-256 of normalized text
    const rawSha = new Uint8Array(
      await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(utf8ToBytes('Hello\nWorld'))),
    );
    expect(h1).not.toContain(bytesToHex(rawSha));

    const t1 = await computePrivateTagLookupHmac(session.tagLookupHmacKey, ' Gratitude ');
    const t2 = await computePrivateTagLookupHmac(session.tagLookupHmacKey, 'gratitude');
    expect(t1).toBe(t2);
    expect(t1).toMatch(/^t1:[0-9a-f]{64}$/);

    session.clear();
    expect(session.isCleared()).toBe(true);
    expect(() => session.recordKey).toThrowError();
    expect(() => session.sourceIntegrityHmacKey).toThrowError();
  });
});
