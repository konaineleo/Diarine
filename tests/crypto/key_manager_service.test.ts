import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeArgon2WorkerRequest, type Argon2WorkerRequest } from '../../src/crypto/argon2.worker.ts';
import {
  ARGON2ID_PRESETS,
  computeTranslationSourceIntegrityHmac,
  type WorkerLike,
} from '../../src/crypto/index.ts';
import {
  changeDiaryPassword,
  inspectAccountKeyStatus,
  KeyManagerError,
  setupInitialDiaryKeys,
  unlockDiaryWithPassword,
  unlockDiaryWithRecoveryKey,
  type KeyStoreAdapter,
  type UserEncryptionKeyHistoryRow,
  type UserEncryptionKeysRow,
} from '../../src/lib/keyManagerService.ts';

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

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  dumpAll(): string {
    return JSON.stringify(Array.from(this.map.entries()));
  }
}

function createInMemoryKeyStore() {
  const keys = new Map<string, UserEncryptionKeysRow>();
  const histories = new Map<string, UserEncryptionKeyHistoryRow[]>();
  let failNextUpdate = false;

  const adapter: KeyStoreAdapter = {
    async fetchKeyState(userId) {
      return {
        keyRow: keys.get(userId) ? structuredClone(keys.get(userId)!) : null,
        historyRows: structuredClone(histories.get(userId) ?? []),
      };
    },
    async insertInitialKeyRecord({ historyRow, keyRow }) {
      const existingHist = histories.get(historyRow.user_id) ?? [];
      if (existingHist.some((h) => h.history_seq === historyRow.history_seq)) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }
      if (keys.has(keyRow.user_id)) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }
      histories.set(historyRow.user_id, [...existingHist, structuredClone(historyRow)]);
      keys.set(keyRow.user_id, structuredClone(keyRow));
    },
    async updatePasswordSlotRecord({ userId, expectedPrevSeq, historyRow, nextKeyRow }) {
      if (failNextUpdate) {
        failNextUpdate = false;
        throw new KeyManagerError('CONFLICT', 'simulated failure');
      }
      const curKey = keys.get(userId);
      const curHist = histories.get(userId) ?? [];
      if (!curKey || curKey.history_seq !== expectedPrevSeq) {
        const err = new Error('concurrent modification') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      if (curHist.some((h) => h.history_seq === historyRow.history_seq)) {
        const err = new Error('duplicate history_seq') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
      histories.set(userId, [...curHist, structuredClone(historyRow)]);
      keys.set(userId, structuredClone(nextKeyRow));
    },
  };

  return {
    adapter,
    keys,
    histories,
    setFailNextUpdate: (v: boolean) => {
      failNextUpdate = v;
    },
  };
}

describe('KeyManagerService (Phase 3 mocked Supabase store)', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const workerOptions = { workerFactory: testWorkerFactory };
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    });
  });

  afterEach(() => {
    storage.clear();
  });

  it('initializes keys, unlocks independently via password & recovery key, and stores zero secrets in localStorage', async () => {
    const store = createInMemoryKeyStore();
    const diaryPassword = 'Diary-Private-Password-01!';

    const setup = await setupInitialDiaryKeys({
      userId,
      diaryPassword,
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    expect(setup.keyRow.history_seq).toBe(1);
    expect(setup.keyRow.dmk_epoch).toBe(1);
    expect(setup.keyRow.password_slot_version).toBe(1);
    expect(setup.keyRow.recovery_slot_version).toBe(1);
    expect(store.histories.get(userId)).toHaveLength(1);

    // Unlock via password vs recovery key produces identical HKDF HMAC keys
    const pwUnlock = await unlockDiaryWithPassword({
      userId,
      diaryPassword,
      store: store.adapter,
      workerOptions,
    });
    const rkUnlock = await unlockDiaryWithRecoveryKey({
      userId,
      recoveryKey: setup.recoveryKeyFormatted,
      store: store.adapter,
    });

    const macInit = await computeTranslationSourceIntegrityHmac(
      setup.sessionKeys.sourceIntegrityHmacKey,
      'Sample diary thought',
    );
    const macPw = await computeTranslationSourceIntegrityHmac(
      pwUnlock.sessionKeys.sourceIntegrityHmacKey,
      'Sample diary thought',
    );
    const macRk = await computeTranslationSourceIntegrityHmac(
      rkUnlock.sessionKeys.sourceIntegrityHmacKey,
      'Sample diary thought',
    );
    expect(macInit).toBe(macPw);
    expect(macInit).toBe(macRk);

    // Ensure localStorage contains NO secrets (no password, no recovery key, no wrapped/raw DMK)
    const serializedStorage = storage.dumpAll();
    expect(serializedStorage).not.toContain(diaryPassword);
    expect(serializedStorage).not.toContain(setup.recoveryKeyFormatted);
    expect(serializedStorage).not.toContain(setup.keyRow.wrapped_dmk_pw.ciphertext);
    expect(serializedStorage).not.toContain(setup.keyRow.wrapped_dmk_rk.ciphertext);
  }, 20_000);

  it('rejects wrong Diary Password and wrong Recovery Key without mutating existing records', async () => {
    const store = createInMemoryKeyStore();
    const setup = await setupInitialDiaryKeys({
      userId,
      diaryPassword: 'Valid-Diary-Password-99!',
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    const keyBefore = structuredClone(store.keys.get(userId));
    const histBefore = structuredClone(store.histories.get(userId));

    await expect(
      unlockDiaryWithPassword({
        userId,
        diaryPassword: 'Wrong-Password-Attempt!',
        store: store.adapter,
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const badRk = setup.recoveryKeyFormatted.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    await expect(
      unlockDiaryWithRecoveryKey({
        userId,
        recoveryKey: badRk,
        store: store.adapter,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    expect(store.keys.get(userId)).toEqual(keyBefore);
    expect(store.histories.get(userId)).toEqual(histBefore);
  }, 20_000);

  it('rewraps Diary Password cleanly while preserving Recovery Key unlock and DMK continuity', async () => {
    const store = createInMemoryKeyStore();
    const setup = await setupInitialDiaryKeys({
      userId,
      diaryPassword: 'Old-Diary-Password-123',
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    const rkSnapshot = structuredClone(setup.keyRow.wrapped_dmk_rk);
    const rkSaltSnapshot = setup.keyRow.rk_salt;

    const changed = await changeDiaryPassword({
      userId,
      unlockWith: { type: 'password', diaryPassword: 'Old-Diary-Password-123' },
      newDiaryPassword: 'New-Diary-Password-456',
      store: store.adapter,
      workerOptions,
    });

    expect(changed.nextKeyRow.history_seq).toBe(2);
    expect(changed.nextKeyRow.password_slot_version).toBe(2);
    expect(changed.nextKeyRow.recovery_slot_version).toBe(1);
    expect(changed.nextKeyRow.rk_salt).toBe(rkSaltSnapshot);
    expect(changed.nextKeyRow.wrapped_dmk_rk).toEqual(rkSnapshot);

    // Old password rejected, new password works, original Recovery Key still works
    await expect(
      unlockDiaryWithPassword({
        userId,
        diaryPassword: 'Old-Diary-Password-123',
        store: store.adapter,
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const newPwUnlock = await unlockDiaryWithPassword({
      userId,
      diaryPassword: 'New-Diary-Password-456',
      store: store.adapter,
      workerOptions,
    });
    const rkUnlock = await unlockDiaryWithRecoveryKey({
      userId,
      recoveryKey: setup.recoveryKeyFormatted,
      store: store.adapter,
    });

    expect(
      await computeTranslationSourceIntegrityHmac(
        newPwUnlock.sessionKeys.sourceIntegrityHmacKey,
        'Same DMK check',
      ),
    ).toBe(
      await computeTranslationSourceIntegrityHmac(
        rkUnlock.sessionKeys.sourceIntegrityHmacKey,
        'Same DMK check',
      ),
    );

    // Failed password change on DB conflict leaves records intact at seq=2
    store.setFailNextUpdate(true);
    await expect(
      changeDiaryPassword({
        userId,
        unlockWith: { type: 'recoveryKey', recoveryKey: setup.recoveryKeyFormatted },
        newDiaryPassword: 'Third-Password-789',
        store: store.adapter,
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(store.keys.get(userId)?.history_seq).toBe(2);
  }, 30_000);

  it('detects key-history signature tampering, tip mismatch, rollback, concurrent init, and incomplete init', async () => {
    const store = createInMemoryKeyStore();
    const setup = await setupInitialDiaryKeys({
      userId,
      diaryPassword: 'Tamper-Test-Password-01',
      store: store.adapter,
      kdfParams: ARGON2ID_PRESETS.interactive,
      workerOptions,
    });

    // 1. Tamper signature in history -> rejected
    const origSig = store.histories.get(userId)![0].signature;
    store.histories.get(userId)![0] = {
      ...store.histories.get(userId)![0],
      signature: 'tampered-signature',
    };
    await expect(
      unlockDiaryWithRecoveryKey({
        userId,
        recoveryKey: setup.recoveryKeyFormatted,
        store: store.adapter,
      }),
    ).rejects.toMatchObject({ code: 'HISTORY_TAMPERED' });
    store.histories.get(userId)![0] = {
      ...store.histories.get(userId)![0],
      signature: origSig,
    };

    // 2. Tamper wrapped_dmk_pw on keyRow without matching history signed_body -> rejected
    const origWrappedPw = structuredClone(store.keys.get(userId)!.wrapped_dmk_pw);
    store.keys.get(userId)!.wrapped_dmk_pw = {
      ...origWrappedPw,
      ciphertext: 'forged-ciphertext',
    };
    await expect(
      unlockDiaryWithRecoveryKey({
        userId,
        recoveryKey: setup.recoveryKeyFormatted,
        store: store.adapter,
      }),
    ).rejects.toMatchObject({ code: 'HISTORY_TAMPERED' });
    store.keys.get(userId)!.wrapped_dmk_pw = origWrappedPw;

    // 3. Upgrade to seq=2 (pins seq=2 checkpoint), then roll DB back to seq=1 -> rejected!
    await changeDiaryPassword({
      userId,
      unlockWith: { type: 'recoveryKey', recoveryKey: setup.recoveryKeyFormatted },
      newDiaryPassword: 'Tamper-Test-Password-02',
      store: store.adapter,
      workerOptions,
    });
    store.keys.set(userId, setup.keyRow);
    store.histories.set(userId, [setup.historyRow]);
    await expect(
      unlockDiaryWithRecoveryKey({
        userId,
        recoveryKey: setup.recoveryKeyFormatted,
        store: store.adapter,
      }),
    ).rejects.toMatchObject({ code: 'HISTORY_TAMPERED' });

    // 4. Concurrent initialization on fresh user B -> one wins, other rejects cleanly without corrupting
    const userB = '22222222-2222-4222-8222-222222222222';
    const [r1, r2] = await Promise.allSettled([
      setupInitialDiaryKeys({
        userId: userB,
        diaryPassword: 'Concurrent-Password-1!',
        store: store.adapter,
        kdfParams: ARGON2ID_PRESETS.interactive,
        workerOptions,
      }),
      setupInitialDiaryKeys({
        userId: userB,
        diaryPassword: 'Concurrent-Password-2!',
        store: store.adapter,
        kdfParams: ARGON2ID_PRESETS.interactive,
        workerOptions,
      }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(store.histories.get(userB)).toHaveLength(1);

    // 5. Partial/incomplete initialization (history present, keyRow missing) -> fails closed
    const userC = '33333333-3333-4333-8333-333333333333';
    store.histories.set(userC, [{ ...setup.historyRow, user_id: userC }]);
    expect(await inspectAccountKeyStatus(userC, store.adapter)).toBe('incomplete');
    await expect(
      setupInitialDiaryKeys({
        userId: userC,
        diaryPassword: 'User-C-Password-123',
        store: store.adapter,
        kdfParams: ARGON2ID_PRESETS.interactive,
        workerOptions,
      }),
    ).rejects.toMatchObject({ code: 'INCOMPLETE_INITIALIZATION' });
  }, 30_000);
});
