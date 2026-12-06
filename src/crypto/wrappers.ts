import { decryptBytesWithAad, encryptBytesWithAad, importAes256GcmKey } from './aead.ts';
import { derivePasswordKekBytes, type DerivePasswordKekOptions } from './argon2Client.ts';
import { ARGON2ID_PRESETS, validateArgon2idParams, validateKdfSalt } from './argon2Params.ts';
import { base64UrlToBytes, bytesToBase64Url, wipeBytes } from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import {
  assertDmkBytes,
  assertPositiveEpoch,
  assertUserId,
  deriveHkdfBits,
  generateDiaryMasterKey,
  generateRecoveryKey,
  generateSalt,
  parseRecoveryKey,
} from './keys.ts';
import { deriveSigningPublicKey } from './signing.ts';
import type {
  Argon2idParams,
  PasswordSlot,
  PasswordWrapAad,
  RecoverySlot,
  RecoveryWrapAad,
} from './types.ts';

function assertSlotVersion(version: number, label: string): void {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new DiaryCryptoError('INVALID_PARAMS', `${label} must be a positive integer.`);
  }
}

/**
 * Canonical AAD for the password-wrapped DMK slot.
 * Contains ONLY password-slot parameters, userId, dmkEpoch, and pkSign (no RK/history fields).
 */
export function buildPasswordWrapAad(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  passwordSlotVersion: number;
  kdfParams: Argon2idParams;
  pwSalt: string;
}): PasswordWrapAad {
  assertUserId(params.userId);
  assertPositiveEpoch(params.dmkEpoch);
  assertSlotVersion(params.passwordSlotVersion, 'passwordSlotVersion');
  if (typeof params.pkSign !== 'string' || params.pkSign.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'pkSign is required for wrap AAD.');
  }
  if (typeof params.pwSalt !== 'string' || params.pwSalt.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'pwSalt is required for password wrap AAD.');
  }
  const validKdf = validateArgon2idParams(params.kdfParams);
  return {
    alg: 'AES-256-GCM',
    dmk_epoch: params.dmkEpoch,
    domain: 'diarine-keywrap-pw',
    kdf_alg: 'argon2id',
    kdf_params: { m: validKdf.m, t: validKdf.t, p: validKdf.p },
    password_slot_version: params.passwordSlotVersion,
    pk_sign: params.pkSign,
    pw_salt: params.pwSalt,
    user_id: params.userId,
  };
}

/**
 * Canonical AAD for the recovery-wrapped DMK slot.
 * Completely independent of password_slot_version, pw_salt, and Argon2id KDF parameters.
 */
export function buildRecoveryWrapAad(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  recoverySlotVersion: number;
  rkSalt: string;
}): RecoveryWrapAad {
  assertUserId(params.userId);
  assertPositiveEpoch(params.dmkEpoch);
  assertSlotVersion(params.recoverySlotVersion, 'recoverySlotVersion');
  if (typeof params.pkSign !== 'string' || params.pkSign.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'pkSign is required for wrap AAD.');
  }
  if (typeof params.rkSalt !== 'string' || params.rkSalt.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'rkSalt is required for recovery wrap AAD.');
  }
  return {
    alg: 'AES-256-GCM',
    dmk_epoch: params.dmkEpoch,
    domain: 'diarine-keywrap-rk',
    pk_sign: params.pkSign,
    recovery_kdf_alg: 'hkdf-sha256-v1',
    recovery_slot_version: params.recoverySlotVersion,
    rk_salt: params.rkSalt,
    user_id: params.userId,
  };
}

export async function wrapDmkWithPassword(params: {
  dmk: Uint8Array;
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  passwordSlotVersion: number;
  diaryPassword: string;
  kdfParams?: Argon2idParams;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<PasswordSlot> {
  assertDmkBytes(params.dmk);
  const kdfParams = validateArgon2idParams(params.kdfParams ?? ARGON2ID_PRESETS.standard);
  const saltBytes = generateSalt(16);
  const pwSalt = bytesToBase64Url(saltBytes);
  let kekBytes: Uint8Array | null = null;

  try {
    kekBytes = await derivePasswordKekBytes(
      params.diaryPassword,
      saltBytes,
      kdfParams,
      params.workerOptions,
    );
    const kekKey = await importAes256GcmKey(kekBytes, ['encrypt']);
    const aad = buildPasswordWrapAad({
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      passwordSlotVersion: params.passwordSlotVersion,
      kdfParams,
      pwSalt,
    });
    const wrappedDmkPw = await encryptBytesWithAad({
      key: kekKey,
      plaintext: params.dmk,
      aad,
    });
    return {
      passwordSlotVersion: params.passwordSlotVersion,
      kdfAlg: 'argon2id',
      kdfParams,
      pwSalt,
      wrappedDmkPw,
    };
  } finally {
    wipeBytes(kekBytes, saltBytes);
  }
}

export async function unwrapDmkWithPassword(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  slot: PasswordSlot;
  diaryPassword: string;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<Uint8Array> {
  const saltBytes = base64UrlToBytes(params.slot.pwSalt);
  validateKdfSalt(saltBytes);
  let kekBytes: Uint8Array | null = null;

  try {
    kekBytes = await derivePasswordKekBytes(
      params.diaryPassword,
      saltBytes,
      params.slot.kdfParams,
      params.workerOptions,
    );
    const kekKey = await importAes256GcmKey(kekBytes, ['decrypt']);
    const aad = buildPasswordWrapAad({
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      passwordSlotVersion: params.slot.passwordSlotVersion,
      kdfParams: params.slot.kdfParams,
      pwSalt: params.slot.pwSalt,
    });
    const dmk = await decryptBytesWithAad({
      key: kekKey,
      envelope: params.slot.wrappedDmkPw,
      aad,
    });
    assertDmkBytes(dmk);
    const derivedPk = await deriveSigningPublicKey(dmk, params.userId, params.dmkEpoch);
    if (derivedPk !== params.pkSign) {
      wipeBytes(dmk);
      throw new DiaryCryptoError(
        'SIGNATURE_INVALID',
        'Unwrapped DMK does not match expected signing public key.',
      );
    }
    return dmk;
  } finally {
    wipeBytes(kekBytes, saltBytes);
  }
}

export async function wrapDmkWithRecoveryKey(params: {
  dmk: Uint8Array;
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  recoverySlotVersion: number;
  recoveryKey: Uint8Array | string;
}): Promise<RecoverySlot> {
  assertDmkBytes(params.dmk);
  const rkBytes =
    typeof params.recoveryKey === 'string'
      ? parseRecoveryKey(params.recoveryKey)
      : new Uint8Array(params.recoveryKey);
  const saltBytes = generateSalt(16);
  const rkSalt = bytesToBase64Url(saltBytes);
  let kekBytes: Uint8Array | null = null;

  try {
    kekBytes = await deriveHkdfBits({
      ikm: rkBytes,
      salt: saltBytes,
      domain: 'recovery-wrap',
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      lengthBytes: 32,
    });
    const kekKey = await importAes256GcmKey(kekBytes, ['encrypt']);
    const aad = buildRecoveryWrapAad({
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      recoverySlotVersion: params.recoverySlotVersion,
      rkSalt,
    });
    const wrappedDmkRk = await encryptBytesWithAad({
      key: kekKey,
      plaintext: params.dmk,
      aad,
    });
    return {
      recoverySlotVersion: params.recoverySlotVersion,
      recoveryKdfAlg: 'hkdf-sha256-v1',
      rkSalt,
      wrappedDmkRk,
    };
  } finally {
    wipeBytes(rkBytes, kekBytes, saltBytes);
  }
}

export async function unwrapDmkWithRecoveryKey(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  slot: RecoverySlot;
  recoveryKey: Uint8Array | string;
}): Promise<Uint8Array> {
  const rkBytes =
    typeof params.recoveryKey === 'string'
      ? parseRecoveryKey(params.recoveryKey)
      : new Uint8Array(params.recoveryKey);
  const saltBytes = base64UrlToBytes(params.slot.rkSalt);
  validateKdfSalt(saltBytes);
  let kekBytes: Uint8Array | null = null;

  try {
    kekBytes = await deriveHkdfBits({
      ikm: rkBytes,
      salt: saltBytes,
      domain: 'recovery-wrap',
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      lengthBytes: 32,
    });
    const kekKey = await importAes256GcmKey(kekBytes, ['decrypt']);
    const aad = buildRecoveryWrapAad({
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      recoverySlotVersion: params.slot.recoverySlotVersion,
      rkSalt: params.slot.rkSalt,
    });
    const dmk = await decryptBytesWithAad({
      key: kekKey,
      envelope: params.slot.wrappedDmkRk,
      aad,
    });
    assertDmkBytes(dmk);
    const derivedPk = await deriveSigningPublicKey(dmk, params.userId, params.dmkEpoch);
    if (derivedPk !== params.pkSign) {
      wipeBytes(dmk);
      throw new DiaryCryptoError(
        'SIGNATURE_INVALID',
        'Unwrapped DMK does not match expected signing public key.',
      );
    }
    return dmk;
  } finally {
    wipeBytes(rkBytes, kekBytes, saltBytes);
  }
}

/**
 * Generates an initial DMK + Recovery Key and creates independent password & recovery wrappers.
 * Wipes raw DMK and RK byte copies internally, returning formatted RK for one-time user display.
 */
export async function initializeKeySlots(params: {
  userId: string;
  diaryPassword: string;
  kdfParams?: Argon2idParams;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<{
  dmkEpoch: 1;
  pkSign: string;
  passwordSlot: PasswordSlot;
  recoverySlot: RecoverySlot;
  recoveryKeyFormatted: string;
}> {
  assertUserId(params.userId);
  const dmk = generateDiaryMasterKey();
  const recovery = generateRecoveryKey();

  try {
    const pkSign = await deriveSigningPublicKey(dmk, params.userId, 1);
    const passwordSlot = await wrapDmkWithPassword({
      dmk,
      userId: params.userId,
      dmkEpoch: 1,
      pkSign,
      passwordSlotVersion: 1,
      diaryPassword: params.diaryPassword,
      kdfParams: params.kdfParams,
      workerOptions: params.workerOptions,
    });
    const recoverySlot = await wrapDmkWithRecoveryKey({
      dmk,
      userId: params.userId,
      dmkEpoch: 1,
      pkSign,
      recoverySlotVersion: 1,
      recoveryKey: recovery.bytes,
    });

    return {
      dmkEpoch: 1,
      pkSign,
      passwordSlot,
      recoverySlot,
      recoveryKeyFormatted: recovery.formatted,
    };
  } finally {
    wipeBytes(dmk, recovery.bytes);
  }
}

/**
 * Re-wraps the password slot (e.g., password change or Argon2id parameter upgrade)
 * while leaving DMK, dmkEpoch, pkSign, and recoverySlot untouched.
 */
export async function rewrapPasswordSlot(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  currentPasswordSlot: PasswordSlot;
  currentRecoverySlot: RecoverySlot;
  unlockWith:
    | { type: 'password'; diaryPassword: string }
    | { type: 'recoveryKey'; recoveryKey: Uint8Array | string };
  newPassword: string;
  newKdfParams?: Argon2idParams;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<{
  passwordSlot: PasswordSlot;
  preservedRecoverySlot: RecoverySlot;
}> {
  let dmk: Uint8Array | null = null;
  try {
    dmk =
      params.unlockWith.type === 'password'
        ? await unwrapDmkWithPassword({
            userId: params.userId,
            dmkEpoch: params.dmkEpoch,
            pkSign: params.pkSign,
            slot: params.currentPasswordSlot,
            diaryPassword: params.unlockWith.diaryPassword,
            workerOptions: params.workerOptions,
          })
        : await unwrapDmkWithRecoveryKey({
            userId: params.userId,
            dmkEpoch: params.dmkEpoch,
            pkSign: params.pkSign,
            slot: params.currentRecoverySlot,
            recoveryKey: params.unlockWith.recoveryKey,
          });

    const nextPasswordSlot = await wrapDmkWithPassword({
      dmk,
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      passwordSlotVersion: params.currentPasswordSlot.passwordSlotVersion + 1,
      diaryPassword: params.newPassword,
      kdfParams: params.newKdfParams ?? params.currentPasswordSlot.kdfParams,
      workerOptions: params.workerOptions,
    });

    return {
      passwordSlot: nextPasswordSlot,
      preservedRecoverySlot: params.currentRecoverySlot,
    };
  } finally {
    wipeBytes(dmk);
  }
}

/**
 * Re-wraps the recovery slot with a brand-new Recovery Key
 * while leaving DMK, dmkEpoch, pkSign, and passwordSlot untouched.
 */
export async function rewrapRecoverySlot(params: {
  userId: string;
  dmkEpoch: number;
  pkSign: string;
  currentPasswordSlot: PasswordSlot;
  currentRecoverySlot: RecoverySlot;
  unlockWith:
    | { type: 'password'; diaryPassword: string }
    | { type: 'recoveryKey'; recoveryKey: Uint8Array | string };
  workerOptions?: DerivePasswordKekOptions;
}): Promise<{
  recoverySlot: RecoverySlot;
  nextRecoveryKeyFormatted: string;
  preservedPasswordSlot: PasswordSlot;
}> {
  let dmk: Uint8Array | null = null;
  const nextRecovery = generateRecoveryKey();

  try {
    dmk =
      params.unlockWith.type === 'password'
        ? await unwrapDmkWithPassword({
            userId: params.userId,
            dmkEpoch: params.dmkEpoch,
            pkSign: params.pkSign,
            slot: params.currentPasswordSlot,
            diaryPassword: params.unlockWith.diaryPassword,
            workerOptions: params.workerOptions,
          })
        : await unwrapDmkWithRecoveryKey({
            userId: params.userId,
            dmkEpoch: params.dmkEpoch,
            pkSign: params.pkSign,
            slot: params.currentRecoverySlot,
            recoveryKey: params.unlockWith.recoveryKey,
          });

    const nextRecoverySlot = await wrapDmkWithRecoveryKey({
      dmk,
      userId: params.userId,
      dmkEpoch: params.dmkEpoch,
      pkSign: params.pkSign,
      recoverySlotVersion: params.currentRecoverySlot.recoverySlotVersion + 1,
      recoveryKey: nextRecovery.bytes,
    });

    return {
      recoverySlot: nextRecoverySlot,
      nextRecoveryKeyFormatted: nextRecovery.formatted,
      preservedPasswordSlot: params.currentPasswordSlot,
    };
  } finally {
    wipeBytes(dmk, nextRecovery.bytes);
  }
}
