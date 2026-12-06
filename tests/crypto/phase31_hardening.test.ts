import { describe, expect, it } from 'vitest';
import { executeArgon2WorkerRequest, type Argon2WorkerRequest } from '../../src/crypto/argon2.worker.ts';
import { ARGON2ID_PRESETS, type WorkerLike } from '../../src/crypto/index.ts';
import { createDiaryLockController } from '../../src/lib/diaryLockController.ts';
import {
  changeDiaryPassword,
  sameJsonValue,
  setupInitialDiaryKeys,
  verifyServerKeyState,
  type KeyStoreAdapter,
  type UserEncryptionKeyHistoryRow,
  type UserEncryptionKeysRow,
} from '../../src/lib/keyManagerService.ts';
import {
  createClearedPasswordChangeFormState,
  createInitialUnlockFormState,
  signOutWithImmediateLock,
  switchUnlockTabState,
} from '../../src/lib/lockUiCleanup.ts';

function createCountingMemoryStore() {
  const keys = new Map<string, UserEncryptionKeysRow>();
  const histories = new Map<string, UserEncryptionKeyHistoryRow[]>();
  const adapter: KeyStoreAdapter = {
    async fetchKeyState(userId) {
      return {
        keyRow: keys.get(userId) ? structuredClone(keys.get(userId)!) : null,
        historyRows: structuredClone(histories.get(userId) ?? []),
      };
    },
    async insertInitialKeyRecord({ historyRow, keyRow }) {
      histories.set(historyRow.user_id, [structuredClone(historyRow)]);
      keys.set(keyRow.user_id, structuredClone(keyRow));
    },
    async updatePasswordSlotRecord({ userId, historyRow, nextKeyRow }) {
      const cur = histories.get(userId) ?? [];
      histories.set(userId, [...cur, structuredClone(historyRow)]);
      keys.set(userId, structuredClone(nextKeyRow));
    },
  };
  return { adapter, keys, histories };
}

describe('Phase 3.1 Canonical JSON comparison (sameJsonValue)', () => {
  it('treats objects with different key insertion orders and nested structures as equal', () => {
    expect(sameJsonValue({ m: 32768, t: 2, p: 1 }, { p: 1, m: 32768, t: 2 })).toBe(true);
    expect(
      sameJsonValue(
        {
          v: 1,
          nested: { z: 'last', a: [1, { y: true, x: false }] },
        },
        {
          nested: { a: [1, { x: false, y: true }], z: 'last' },
          v: 1,
        },
      ),
    ).toBe(true);
  });

  it('distinguishes unequal values and safely handles invalid/unsupported JSON inputs', () => {
    expect(sameJsonValue({ m: 32768, t: 2, p: 1 }, { m: 65536, t: 2, p: 1 })).toBe(false);
    expect(sameJsonValue([1, 2], [2, 1])).toBe(false);
    expect(sameJsonValue(undefined, undefined)).toBe(false);
    expect(sameJsonValue({ n: Number.NaN }, { n: Number.NaN })).toBe(false);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(sameJsonValue(circular, {})).toBe(false);
  });

  it('accepts PostgreSQL jsonb key reordering in verifyServerKeyState', async () => {
    let workerCount = 0;
    const workerFactory = (): WorkerLike => {
      workerCount += 1;
      const listeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(t, fn) {
          if (t === 'message') listeners.add(fn);
        },
        removeEventListener(t, fn) {
          if (t === 'message') listeners.delete(fn);
        },
        postMessage(msg) {
          queueMicrotask(() => {
            void executeArgon2WorkerRequest(msg as Argon2WorkerRequest).then((resp) => {
              for (const fn of listeners) fn({ data: resp });
            });
          });
        },
        terminate() {},
      };
    };

    const userId = '66666666-6666-4666-8666-666666666666';
    const store = createCountingMemoryStore();
    await setupInitialDiaryKeys({
      userId,
      diaryPassword: 'Canonical-Json-Pass-01!',
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions: { workerFactory },
    });

    const keyRow = store.keys.get(userId)!;
    const histRow = store.histories.get(userId)![0];

    // Reorder JSON object keys as PostgreSQL jsonb might return them
    const reorderedKeyRow: UserEncryptionKeysRow = {
      ...keyRow,
      kdf_params: {
        p: keyRow.kdf_params.p,
        t: keyRow.kdf_params.t,
        m: keyRow.kdf_params.m,
      },
      wrapped_dmk_pw: {
        iv: keyRow.wrapped_dmk_pw.iv,
        ciphertext: keyRow.wrapped_dmk_pw.ciphertext,
        v: keyRow.wrapped_dmk_pw.v,
      },
    };

    const verified = await verifyServerKeyState({
      userId,
      keyRow: reorderedKeyRow,
      historyRows: [histRow],
    });
    expect(verified.latestRecord.historySeq).toBe(1);
    expect(workerCount).toBe(1);
  });
});

describe('Phase 3.1 Single-pass Argon2id password rotation efficiency', () => {
  it('runs Argon2id exactly once per password slot unwrap/wrap during changeDiaryPassword', async () => {
    let workerCalls = 0;
    const workerFactory = (): WorkerLike => {
      workerCalls += 1;
      const listeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(t, fn) {
          if (t === 'message') listeners.add(fn);
        },
        removeEventListener(t, fn) {
          if (t === 'message') listeners.delete(fn);
        },
        postMessage(msg) {
          queueMicrotask(() => {
            void executeArgon2WorkerRequest(msg as Argon2WorkerRequest).then((resp) => {
              for (const fn of listeners) fn({ data: resp });
            });
          });
        },
        terminate() {},
      };
    };

    const userId = '77777777-7777-4777-8777-777777777777';
    const store = createCountingMemoryStore();
    const setup = await setupInitialDiaryKeys({
      userId,
      diaryPassword: 'Password-Alpha-01',
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions: { workerFactory },
    });
    expect(workerCalls).toBe(1);

    // Changing with current password: 1 unwrap + 1 wrap = 2 calls (NOT 3!)
    workerCalls = 0;
    await changeDiaryPassword({
      userId,
      unlockWith: { type: 'password', diaryPassword: 'Password-Alpha-01' },
      newDiaryPassword: 'Password-Beta-02',
      store: store.adapter,
      workerOptions: { workerFactory },
    });
    expect(workerCalls).toBe(2);

    // Changing via Recovery Key: 0 unwrap worker calls + 1 wrap = 1 call (NOT 2!)
    workerCalls = 0;
    await changeDiaryPassword({
      userId,
      unlockWith: { type: 'recoveryKey', recoveryKey: setup.recoveryKeyFormatted },
      newDiaryPassword: 'Password-Gamma-03',
      store: store.adapter,
      workerOptions: { workerFactory },
    });
    expect(workerCalls).toBe(1);
  }, 20_000);
});

describe('Phase 3.1 Lock-before-signout & UI credential cleanup helpers', () => {
  it('clears DMK session keys synchronously before pending or failed signOut completes', async () => {
    const workerFactory = (): WorkerLike => {
      const listeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(t, fn) {
          if (t === 'message') listeners.add(fn);
        },
        removeEventListener(t, fn) {
          if (t === 'message') listeners.delete(fn);
        },
        postMessage(msg) {
          queueMicrotask(() => {
            void executeArgon2WorkerRequest(msg as Argon2WorkerRequest).then((resp) => {
              for (const fn of listeners) fn({ data: resp });
            });
          });
        },
        terminate() {},
      };
    };

    const userId = '88888888-8888-4888-8888-888888888888';
    const store = createCountingMemoryStore();
    const controller = createDiaryLockController({
      store: store.adapter,
      workerOptions: { workerFactory },
      inactivityTimeoutMs: 15 * 60 * 1000,
    });

    await controller.syncAuthContext({
      userId,
      configured: true,
      isDevPreview: false,
      authLoading: false,
    });
    await controller.setupDiaryKeys('Signout-Check-Pass-01!', ARGON2ID_PRESETS.interactive);
    const activeKeys = controller.getSnapshot().sessionKeys!;
    expect(activeKeys.isCleared()).toBe(false);

    // 1. Slow/pending signOut network request: keys MUST ALREADY be cleared before signOut resolves
    let resolveSignOut!: () => void;
    const pendingPromise = new Promise<void>((res) => {
      resolveSignOut = res;
    });
    const signOutTask = signOutWithImmediateLock(() => controller.lockDiary(), () => pendingPromise);
    expect(controller.getSnapshot().status).toBe('locked');
    expect(controller.getSnapshot().sessionKeys).toBeNull();
    expect(activeKeys.isCleared()).toBe(true);
    resolveSignOut();
    expect(await signOutTask).toEqual({ signedOut: true });

    // 2. Failing signOut network request: diary stays locked and cleared
    await controller.unlockWithPassword('Signout-Check-Pass-01!');
    const keysBeforeFail = controller.getSnapshot().sessionKeys!;
    const failRes = await signOutWithImmediateLock(
      () => controller.lockDiary(),
      async () => {
        throw new Error('Network offline');
      },
    );
    expect(failRes).toEqual({ signedOut: false });
    expect(controller.getSnapshot().status).toBe('locked');
    expect(keysBeforeFail.isCleared()).toBe(true);

    controller.dispose();
  }, 15_000);

  it('clears hidden unlock tab inputs and cancelled password-change form inputs', () => {
    const withPassword = {
      ...createInitialUnlockFormState(),
      mode: 'password' as const,
      diaryPassword: 'secret-diary-password',
      showPassword: true,
    };
    const switchedToRecovery = switchUnlockTabState(withPassword, 'recovery');
    expect(switchedToRecovery.mode).toBe('recovery');
    expect(switchedToRecovery.diaryPassword).toBe('');
    expect(switchedToRecovery.showPassword).toBe(false);

    const withRecovery = {
      ...switchedToRecovery,
      recoveryKeyInput: 'ABCD-EFGH-1234',
      resetNewPassword: 'new-pw-value',
      resetConfirmPassword: 'new-pw-value',
    };
    const switchedToPassword = switchUnlockTabState(withRecovery, 'password');
    expect(switchedToPassword.mode).toBe('password');
    expect(switchedToPassword.recoveryKeyInput).toBe('');
    expect(switchedToPassword.resetNewPassword).toBe('');
    expect(switchedToPassword.resetConfirmPassword).toBe('');

    const clearedChangeForm = createClearedPasswordChangeFormState(false);
    expect(clearedChangeForm).toEqual({
      showChangeForm: false,
      currentPw: '',
      newPw: '',
      confirmNewPw: '',
    });
  });
});
