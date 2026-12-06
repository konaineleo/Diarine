import { describe, expect, it } from 'vitest';
import {
  executeArgon2WorkerRequest,
  type Argon2WorkerRequest,
} from '../../src/crypto/argon2.worker.ts';
import {
  ARGON2ID_PRESETS,
  bytesToHex,
  computeHistoryRecordHash,
  constantTimeEqual,
  deriveSigningPublicKey,
  generateDiaryMasterKey,
  initializeKeySlots,
  rewrapPasswordSlot,
  rewrapRecoverySlot,
  signKeyHistoryRecord,
  unwrapDmkWithPassword,
  unwrapDmkWithRecoveryKey,
  verifyHistoryChain,
  type KeyHistoryRecord,
  type WorkerLike,
} from '../../src/crypto/index.ts';

function testWorkerFactory(): WorkerLike {
  const listeners = new Set<(ev: unknown) => void>();
  return {
    addEventListener(type, fn) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') listeners.delete(fn);
    },
    postMessage(message) {
      queueMicrotask(() => {
        void executeArgon2WorkerRequest(message as Argon2WorkerRequest).then((resp) => {
          for (const fn of listeners) fn({ data: resp });
        });
      });
    },
    terminate() {},
  };
}

describe('Independent password & recovery wrappers', () => {
  const userId = '550e8400-e29b-41d4-a716-446655440000';
  const workerOptions = { workerFactory: testWorkerFactory };

  it('unwraps identical DMK with initial password or recovery key and rejects wrong credentials', async () => {
    const init = await initializeKeySlots({
      userId,
      diaryPassword: 'initial-diary-password',
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    const dmkFromPw = await unwrapDmkWithPassword({
      userId,
      dmkEpoch: init.dmkEpoch,
      pkSign: init.pkSign,
      slot: init.passwordSlot,
      diaryPassword: 'initial-diary-password',
      workerOptions,
    });
    const dmkFromRk = await unwrapDmkWithRecoveryKey({
      userId,
      dmkEpoch: init.dmkEpoch,
      pkSign: init.pkSign,
      slot: init.recoverySlot,
      recoveryKey: init.recoveryKeyFormatted,
    });

    expect(constantTimeEqual(dmkFromPw, dmkFromRk)).toBe(true);

    await expect(
      unwrapDmkWithPassword({
        userId,
        dmkEpoch: init.dmkEpoch,
        pkSign: init.pkSign,
        slot: init.passwordSlot,
        diaryPassword: 'wrong-password',
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    const wrongRk = init.recoveryKeyFormatted.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    await expect(
      unwrapDmkWithRecoveryKey({
        userId,
        dmkEpoch: init.dmkEpoch,
        pkSign: init.pkSign,
        slot: init.recoverySlot,
        recoveryKey: wrongRk,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });
  }, 20_000);

  it('keeps password and recovery slots completely independent across rotations', async () => {
    const init = await initializeKeySlots({
      userId,
      diaryPassword: 'pw-one',
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    const originalDmk = await unwrapDmkWithRecoveryKey({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: init.recoverySlot,
      recoveryKey: init.recoveryKeyFormatted,
    });

    // 1. Change diary password & upgrade Argon2id iterations (m=32768, t=3 -> t=4)
    const pwChanged = await rewrapPasswordSlot({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      currentPasswordSlot: init.passwordSlot,
      currentRecoverySlot: init.recoverySlot,
      unlockWith: { type: 'password', diaryPassword: 'pw-one' },
      newPassword: 'pw-two-stronger',
      newKdfParams: { m: 32768, t: 4, p: 1 },
      workerOptions,
    });

    expect(pwChanged.passwordSlot.passwordSlotVersion).toBe(2);
    expect(pwChanged.preservedRecoverySlot).toEqual(init.recoverySlot);

    // Original Recovery Key STILL unwraps exact same DMK!
    const dmkStillRk1 = await unwrapDmkWithRecoveryKey({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: pwChanged.preservedRecoverySlot,
      recoveryKey: init.recoveryKeyFormatted,
    });
    expect(bytesToHex(dmkStillRk1)).toBe(bytesToHex(originalDmk));

    // Old password rejected, new password succeeds
    await expect(
      unwrapDmkWithPassword({
        userId,
        dmkEpoch: 1,
        pkSign: init.pkSign,
        slot: pwChanged.passwordSlot,
        diaryPassword: 'pw-one',
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    const dmkFromPw2 = await unwrapDmkWithPassword({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: pwChanged.passwordSlot,
      diaryPassword: 'pw-two-stronger',
      workerOptions,
    });
    expect(bytesToHex(dmkFromPw2)).toBe(bytesToHex(originalDmk));

    // 2. Rotate Recovery Key while keeping pw-two-stronger untouched
    const rkRotated = await rewrapRecoverySlot({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      currentPasswordSlot: pwChanged.passwordSlot,
      currentRecoverySlot: pwChanged.preservedRecoverySlot,
      unlockWith: { type: 'password', diaryPassword: 'pw-two-stronger' },
      workerOptions,
    });

    expect(rkRotated.recoverySlot.recoverySlotVersion).toBe(2);
    expect(rkRotated.preservedPasswordSlot).toEqual(pwChanged.passwordSlot);

    // Current password STILL works; old RK fails; new RK works
    const dmkStillPw2 = await unwrapDmkWithPassword({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: rkRotated.preservedPasswordSlot,
      diaryPassword: 'pw-two-stronger',
      workerOptions,
    });
    expect(bytesToHex(dmkStillPw2)).toBe(bytesToHex(originalDmk));

    await expect(
      unwrapDmkWithRecoveryKey({
        userId,
        dmkEpoch: 1,
        pkSign: init.pkSign,
        slot: rkRotated.recoverySlot,
        recoveryKey: init.recoveryKeyFormatted,
      }),
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    const dmkFromRk2 = await unwrapDmkWithRecoveryKey({
      userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: rkRotated.recoverySlot,
      recoveryKey: rkRotated.nextRecoveryKeyFormatted,
    });
    expect(bytesToHex(dmkFromRk2)).toBe(bytesToHex(originalDmk));
  }, 30_000);
});

describe('Ed25519 signing-key derivation & history chain verification', () => {
  const userId = '550e8400-e29b-41d4-a716-446655440099';

  function fakeSlotEnv(label: string) {
    return {
      v: 1 as const,
      iv: `iv-${label}`,
      ciphertext: `ct-${label}`,
    };
  }

  it('signs and verifies multi-step key history including dual-signed epoch transitions, and detects tampering', async () => {
    const dmk1 = generateDiaryMasterKey();
    const dmk2 = generateDiaryMasterKey();
    const pk1 = await deriveSigningPublicKey(dmk1, userId, 1);
    const pk2 = await deriveSigningPublicKey(dmk2, userId, 2);
    expect(pk1).not.toBe(pk2);

    const rec1 = await signKeyHistoryRecord({
      dmk: dmk1,
      body: {
        user_id: userId,
        history_seq: 1,
        dmk_epoch: 1,
        pk_sign: pk1,
        prev_pk_sign: null,
        prev_record_hash: null,
        password_slot: {
          password_slot_version: 1,
          kdf_alg: 'argon2id',
          kdf_params: ARGON2ID_PRESETS.interactive,
          pw_salt: 'salt-pw-1',
          wrapped_dmk_pw: fakeSlotEnv('pw1'),
        },
        recovery_slot: {
          recovery_slot_version: 1,
          recovery_kdf_alg: 'hkdf-sha256-v1',
          rk_salt: 'salt-rk-1',
          wrapped_dmk_rk: fakeSlotEnv('rk1'),
        },
      },
    });

    const hash1 = await computeHistoryRecordHash(rec1.signedBody);
    const rec2 = await signKeyHistoryRecord({
      dmk: dmk1,
      body: {
        ...rec1.signedBody,
        history_seq: 2,
        prev_record_hash: hash1,
        password_slot: {
          ...rec1.signedBody.password_slot,
          password_slot_version: 2,
          wrapped_dmk_pw: fakeSlotEnv('pw2'),
        },
      },
    });

    const hash2 = await computeHistoryRecordHash(rec2.signedBody);
    const rec3 = await signKeyHistoryRecord({
      dmk: dmk2,
      prevDmk: dmk1,
      body: {
        user_id: userId,
        history_seq: 3,
        dmk_epoch: 2,
        pk_sign: pk2,
        prev_pk_sign: pk1,
        prev_record_hash: hash2,
        password_slot: {
          password_slot_version: 3,
          kdf_alg: 'argon2id',
          kdf_params: ARGON2ID_PRESETS.interactive,
          pw_salt: 'salt-pw-3',
          wrapped_dmk_pw: fakeSlotEnv('pw3'),
        },
        recovery_slot: {
          recovery_slot_version: 2,
          recovery_kdf_alg: 'hkdf-sha256-v1',
          rk_salt: 'salt-rk-2',
          wrapped_dmk_rk: fakeSlotEnv('rk2'),
        },
      },
    });

    const validResult = await verifyHistoryChain([rec1, rec2, rec3], userId);
    expect(validResult.valid).toBe(true);

    // Tamper signature on rec2
    const badSigChain: KeyHistoryRecord[] = [
      rec1,
      { ...rec2, signature: rec1.signature },
      rec3,
    ];
    expect((await verifyHistoryChain(badSigChain, userId)).valid).toBe(false);

    // Tamper transition signature on epoch change
    const badTransitionChain: KeyHistoryRecord[] = [
      rec1,
      rec2,
      { ...rec3, transitionSigOld: rec3.signature },
    ];
    expect((await verifyHistoryChain(badTransitionChain, userId)).valid).toBe(false);

    // Sequence gap
    expect((await verifyHistoryChain([rec1, rec3], userId)).valid).toBe(false);
  });
});
