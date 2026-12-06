import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalizeJcs,
  decryptBytesWithAad,
  decryptJsonWithAad,
  DiaryCryptoError,
  encryptBytesWithAad,
  encryptJsonWithAad,
  importAes256GcmKey,
  randomBytes,
  utf8ToBytes,
} from '../../src/crypto/index.ts';

describe('RFC 8785 JCS canonicalization', () => {
  it('produces identical canonical JSON regardless of property insertion order', () => {
    const a = { z: 1, a: { d: true, b: [3, 2, 1] }, m: 'hello' };
    const b = { m: 'hello', a: { b: [3, 2, 1], d: true }, z: 1 };
    expect(canonicalizeJcs(a)).toBe(canonicalizeJcs(b));
    expect(canonicalizeJcs(a)).toBe('{"a":{"b":[3,2,1],"d":true},"m":"hello","z":1}');
  });

  it('normalizes -0 to 0 and rejects NaN / Infinity', () => {
    expect(canonicalizeJcs({ n: -0 })).toBe('{"n":0}');
    expect(() => canonicalizeJcs({ bad: Number.NaN })).toThrowError(DiaryCryptoError);
    expect(() => canonicalizeJcs({ bad: Number.POSITIVE_INFINITY })).toThrowError(DiaryCryptoError);
  });
});

describe('AES-256-GCM authenticated encryption & nonce uniqueness', () => {
  it('round-trips binary and JSON payloads with canonical JCS AAD', async () => {
    const key = await importAes256GcmKey(randomBytes(32));
    const aadA = { userId: 'u-1', entryId: 'e-1', v: 1 };
    const aadB = { v: 1, entryId: 'e-1', userId: 'u-1' };

    const env = await encryptJsonWithAad({
      key,
      value: { title: 'Quiet rain', content: 'Aaj ka din peaceful tha.', isFavorite: true },
      aad: aadA,
    });

    const decoded = await decryptJsonWithAad<{
      title: string;
      content: string;
      isFavorite: boolean;
    }>({
      key,
      envelope: env,
      aad: aadB,
    });

    expect(decoded).toEqual({
      title: 'Quiet rain',
      content: 'Aaj ka din peaceful tha.',
      isFavorite: true,
    });
  });

  it('fails closed on ciphertext, IV, AAD, or key tampering', async () => {
    const keyA = await importAes256GcmKey(randomBytes(32));
    const keyB = await importAes256GcmKey(randomBytes(32));
    const aad = { userId: 'u-1', recordId: 'r-1' };
    const envelope = await encryptBytesWithAad({
      key: keyA,
      plaintext: utf8ToBytes('top secret memory'),
      aad,
    });

    // Tamper ciphertext byte
    const ctBytes = base64UrlToBytes(envelope.ciphertext);
    ctBytes[0] ^= 0xff;
    await expect(
      decryptBytesWithAad({
        key: keyA,
        envelope: { ...envelope, ciphertext: bytesToBase64Url(ctBytes) },
        aad,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Tamper IV byte
    const ivBytes = base64UrlToBytes(envelope.iv);
    ivBytes[ivBytes.length - 1] ^= 0x01;
    await expect(
      decryptBytesWithAad({
        key: keyA,
        envelope: { ...envelope, iv: bytesToBase64Url(ivBytes) },
        aad,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Tamper AAD field
    await expect(
      decryptBytesWithAad({
        key: keyA,
        envelope,
        aad: { userId: 'u-2', recordId: 'r-1' },
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Wrong key
    await expect(
      decryptBytesWithAad({
        key: keyB,
        envelope,
        aad,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
  });

  it('generates unique 96-bit IVs across repeated encryption operations', async () => {
    const key = await importAes256GcmKey(randomBytes(32));
    const plaintext = utf8ToBytes('same plaintext');
    const aad = { v: 1 };
    const ivSet = new Set<string>();

    for (let i = 0; i < 200; i += 1) {
      const env = await encryptBytesWithAad({ key, plaintext, aad });
      expect(base64UrlToBytes(env.iv).byteLength).toBe(12);
      ivSet.add(env.iv);
    }

    expect(ivSet.size).toBe(200);
  });
});
