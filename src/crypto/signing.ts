import * as ed25519 from '@noble/ed25519';
import { canonicalizeJcsBytes, sha256, sha256Base64Url } from './canonical.ts';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  utf8ToBytes,
  wipeBytes,
} from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import { assertDmkBytes, assertPositiveEpoch, assertUserId, deriveHkdfBits } from './keys.ts';
import type { KeyHistoryRecord, SignedKeyHistoryBody } from './types.ts';

const ED25519_KEY_BYTES = 32;
const ED25519_SIG_BYTES = 64;
const KEY_HISTORY_SIG_DOMAIN = utf8ToBytes('diarine:key-history:v1');
const KEY_TRANSITION_SIG_DOMAIN = utf8ToBytes('diarine:key-transition:v1');

function concatBytes(prefix: Uint8Array, body: Uint8Array): Uint8Array {
  const merged = new Uint8Array(prefix.byteLength + body.byteLength);
  merged.set(prefix, 0);
  merged.set(body, prefix.byteLength);
  return merged;
}

async function computeDomainMessageDigest(
  domainPrefix: Uint8Array,
  payloadBytes: Uint8Array,
): Promise<Uint8Array> {
  return await sha256(concatBytes(domainPrefix, payloadBytes));
}

/**
 * Derives the deterministic 32-byte Ed25519 seed for (DMK, userId, dmkEpoch).
 * Caller MUST wipe the returned seed buffer immediately after use.
 */
export async function deriveEd25519SigningSeed(
  dmk: Uint8Array,
  userId: string,
  dmkEpoch: number,
): Promise<Uint8Array> {
  assertDmkBytes(dmk);
  assertUserId(userId);
  assertPositiveEpoch(dmkEpoch);

  const salt = utf8ToBytes(`${userId}:${dmkEpoch}:${'diarine-sign-salt'}`);
  return await deriveHkdfBits({
    ikm: dmk,
    salt,
    domain: 'ed25519-seed',
    userId,
    dmkEpoch,
    lengthBytes: ED25519_KEY_BYTES,
  });
}

/**
 * Derives only the base64url Ed25519 public verification key from DMK + epoch,
 * wiping the temporary secret seed before returning.
 */
export async function deriveSigningPublicKey(
  dmk: Uint8Array,
  userId: string,
  dmkEpoch: number,
): Promise<string> {
  const seed = await deriveEd25519SigningSeed(dmk, userId, dmkEpoch);
  try {
    const pub = await ed25519.getPublicKeyAsync(seed);
    return bytesToBase64Url(pub);
  } finally {
    wipeBytes(seed);
  }
}

/**
 * Computes canonical SHA-256 base64url hash of a signed key-history body for hash-chain linking.
 */
export async function computeHistoryRecordHash(signedBody: SignedKeyHistoryBody): Promise<string> {
  return await sha256Base64Url(canonicalizeJcsBytes(signedBody));
}

/**
 * Signs an arbitrary binary payload using the DMK-derived Ed25519 key for dmkEpoch.
 */
export async function signWithDmkEpoch(params: {
  dmk: Uint8Array;
  userId: string;
  dmkEpoch: number;
  message: Uint8Array;
}): Promise<string> {
  if (!(params.message instanceof Uint8Array)) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Message to sign must be a Uint8Array.');
  }
  const seed = await deriveEd25519SigningSeed(params.dmk, params.userId, params.dmkEpoch);
  try {
    const sig = await ed25519.signAsync(params.message, seed);
    return bytesToBase64Url(sig);
  } finally {
    wipeBytes(seed);
  }
}

export async function verifyEd25519Signature(params: {
  publicKeyBase64Url: string;
  message: Uint8Array;
  signatureBase64Url: string;
}): Promise<boolean> {
  if (!(params.message instanceof Uint8Array)) {
    return false;
  }
  try {
    const pubBytes = base64UrlToBytes(params.publicKeyBase64Url);
    const sigBytes = base64UrlToBytes(params.signatureBase64Url);
    if (
      pubBytes.byteLength !== ED25519_KEY_BYTES ||
      sigBytes.byteLength !== ED25519_SIG_BYTES
    ) {
      return false;
    }
    return await ed25519.verifyAsync(sigBytes, params.message, pubBytes, { zip215: false });
  } catch {
    return false;
  }
}

/**
 * Signs a canonical key-history record with the active DMK's Ed25519 key
 * (and optionally signs the epoch transition with prevDmk if dmkEpoch increased).
 */
export async function signKeyHistoryRecord(params: {
  body: SignedKeyHistoryBody;
  dmk: Uint8Array;
  prevDmk?: Uint8Array;
}): Promise<KeyHistoryRecord> {
  const { body, dmk, prevDmk } = params;
  assertUserId(body.user_id);
  assertPositiveEpoch(body.dmk_epoch);

  const derivedPkSign = await deriveSigningPublicKey(dmk, body.user_id, body.dmk_epoch);
  if (derivedPkSign !== body.pk_sign) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'Signed history body pk_sign does not match DMK-derived public key.',
    );
  }

  const canonicalBody = canonicalizeJcsBytes(body);
  const selfDigest = await computeDomainMessageDigest(KEY_HISTORY_SIG_DOMAIN, canonicalBody);
  const signature = await signWithDmkEpoch({
    dmk,
    userId: body.user_id,
    dmkEpoch: body.dmk_epoch,
    message: selfDigest,
  });

  let transitionSigOld: string | null = null;
  if (body.prev_pk_sign !== null) {
    if (!prevDmk) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'Previous DMK is required to dual-sign a DMK epoch transition.',
      );
    }
    if (body.dmk_epoch < 2) {
      throw new DiaryCryptoError('INVALID_PARAMS', 'Epoch transition requires dmk_epoch >= 2.');
    }
    const prevPkDerived = await deriveSigningPublicKey(dmkEpochCheck(prevDmk), body.user_id, body.dmk_epoch - 1);
    if (prevPkDerived !== body.prev_pk_sign) {
      throw new DiaryCryptoError(
        'INVALID_KEY',
        'Previous DMK does not match prev_pk_sign in signed history body.',
      );
    }
    const transitionDigest = await computeDomainMessageDigest(
      KEY_TRANSITION_SIG_DOMAIN,
      canonicalBody,
    );
    transitionSigOld = await signWithDmkEpoch({
      dmk: prevDmk,
      userId: body.user_id,
      dmkEpoch: body.dmk_epoch - 1,
      message: transitionDigest,
    });
  }

  return {
    userId: body.user_id,
    historySeq: body.history_seq,
    dmkEpoch: body.dmk_epoch,
    passwordSlotVersion: body.password_slot.password_slot_version,
    recoverySlotVersion: body.recovery_slot.recovery_slot_version,
    pkSign: body.pk_sign,
    prevPkSign: body.prev_pk_sign,
    prevRecordHash: body.prev_record_hash,
    signedBody: body,
    signature,
    transitionSigOld,
  };
}

function dmkEpochCheck(dmk: Uint8Array): Uint8Array {
  assertDmkBytes(dmk);
  return dmk;
}

/**
 * Verifies cryptographic signatures, sequence continuity, hash linkage, and epoch transitions
 * across an ordered key-history chain in memory (no DB access).
 */
export async function verifyHistoryChain(
  records: readonly KeyHistoryRecord[],
  expectedUserId?: string,
): Promise<{ valid: true; latest: KeyHistoryRecord } | { valid: false; reason: string }> {
  if (!Array.isArray(records) || records.length === 0) {
    return { valid: false, reason: 'Key history chain is empty.' };
  }

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const body = rec.signedBody;
    if (!body) {
      return { valid: false, reason: `Record at index ${i} is missing signedBody.` };
    }

    if (expectedUserId && rec.userId !== expectedUserId) {
      return { valid: false, reason: 'History record userId mismatch.' };
    }

    if (
      rec.userId !== body.user_id ||
      rec.historySeq !== body.history_seq ||
      rec.dmkEpoch !== body.dmk_epoch ||
      rec.pkSign !== body.pk_sign ||
      rec.prevPkSign !== body.prev_pk_sign ||
      rec.prevRecordHash !== body.prev_record_hash ||
      rec.passwordSlotVersion !== body.password_slot.password_slot_version ||
      rec.recoverySlotVersion !== body.recovery_slot.recovery_slot_version
    ) {
      return { valid: false, reason: `Row metadata mismatch against signedBody at seq ${rec.historySeq}.` };
    }

    const canonicalBody = canonicalizeJcsBytes(body);
    const selfDigest = await computeDomainMessageDigest(KEY_HISTORY_SIG_DOMAIN, canonicalBody);
    const sigOk = await verifyEd25519Signature({
      publicKeyBase64Url: rec.pkSign,
      message: selfDigest,
      signatureBase64Url: rec.signature,
    });
    if (!sigOk) {
      return { valid: false, reason: `Invalid Ed25519 signature at seq ${rec.historySeq}.` };
    }

    if (i === 0) {
      if (
        rec.historySeq !== 1 ||
        rec.dmkEpoch !== 1 ||
        rec.prevRecordHash !== null ||
        rec.prevPkSign !== null ||
        rec.transitionSigOld !== null
      ) {
        return { valid: false, reason: 'Genesis history record must start at seq 1, epoch 1 with null links.' };
      }
      continue;
    }

    const prev = records[i - 1];
    if (rec.userId !== prev.userId) {
      return { valid: false, reason: 'Mixed userIds inside key history chain.' };
    }
    if (rec.historySeq !== prev.historySeq + 1) {
      return { valid: false, reason: `Non-contiguous historySeq (${prev.historySeq} -> ${rec.historySeq}).` };
    }

    const expectedPrevHash = await computeHistoryRecordHash(prev.signedBody);
    if (rec.prevRecordHash !== expectedPrevHash) {
      return { valid: false, reason: `Hash chain mismatch at seq ${rec.historySeq}.` };
    }

    if (rec.dmkEpoch === prev.dmkEpoch) {
      if (
        rec.pkSign !== prev.pkSign ||
        rec.prevPkSign !== null ||
        rec.transitionSigOld !== null
      ) {
        return { valid: false, reason: `Same-epoch record cannot alter pkSign or carry transitionSigOld at seq ${rec.historySeq}.` };
      }
      if (
        rec.passwordSlotVersion < prev.passwordSlotVersion ||
        rec.recoverySlotVersion < prev.recoverySlotVersion
      ) {
        return { valid: false, reason: `Slot version rollback detected at seq ${rec.historySeq}.` };
      }
    } else if (rec.dmkEpoch === prev.dmkEpoch + 1) {
      if (rec.pkSign === prev.pkSign || rec.prevPkSign !== prev.pkSign || !rec.transitionSigOld) {
        return { valid: false, reason: `Missing or invalid epoch transition metadata at seq ${rec.historySeq}.` };
      }
      const transitionDigest = await computeDomainMessageDigest(
        KEY_TRANSITION_SIG_DOMAIN,
        canonicalBody,
      );
      const transOk = await verifyEd25519Signature({
        publicKeyBase64Url: prev.pkSign,
        message: transitionDigest,
        signatureBase64Url: rec.transitionSigOld,
      });
      if (!transOk) {
        return { valid: false, reason: `Invalid old-key transition signature at seq ${rec.historySeq}.` };
      }
    } else {
      return { valid: false, reason: `Invalid dmkEpoch jump (${prev.dmkEpoch} -> ${rec.dmkEpoch}).` };
    }
  }

  return { valid: true, latest: records[records.length - 1] };
}
