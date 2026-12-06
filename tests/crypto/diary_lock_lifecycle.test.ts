import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeArgon2WorkerRequest, type Argon2WorkerRequest } from '../../src/crypto/argon2.worker.ts';
import { ARGON2ID_PRESETS, type WorkerLike } from '../../src/crypto/index.ts';
import { DIARY_INACTIVITY_LOCK_MS } from '../../src/contexts/useDiaryLock.ts';
import { createDiaryLockController } from '../../src/lib/diaryLockController.ts';
import type {
  KeyStoreAdapter,
  UserEncryptionKeyHistoryRow,
  UserEncryptionKeysRow,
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

function createMemoryStore(): KeyStoreAdapter {
  const keys = new Map<string, UserEncryptionKeysRow>();
  const histories = new Map<string, UserEncryptionKeyHistoryRow[]>();
  return {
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
}

describe('DiaryLockController lifecycle (manual, 15m inactivity, sign-out, unload)', () => {
  const userId = '44444444-4444-4444-8444-444444444444';
  const workerOptions = { workerFactory: testWorkerFactory };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('locks manually, automatically after 15 minutes of inactivity, on visibility wake, on tab close, and on sign-out', async () => {
    const store = createMemoryStore();
    const controller = createDiaryLockController({
      store,
      workerOptions,
      inactivityTimeoutMs: DIARY_INACTIVITY_LOCK_MS,
    });

    expect(DIARY_INACTIVITY_LOCK_MS).toBe(15 * 60 * 1000);

    await controller.syncAuthContext({
      userId,
      configured: true,
      isDevPreview: false,
      authLoading: false,
    });
    expect(controller.getSnapshot().status).toBe('unconfigured');

    // Setup initial keys -> transitions to unlocked with in-RAM sessionKeys
    const { recoveryKey } = await controller.setupDiaryKeys(
      'Lifecycle-Diary-Pass-01!',
      ARGON2ID_PRESETS.interactive,
    );
    expect(controller.getSnapshot().status).toBe('unlocked');
    expect(controller.getSnapshot().pendingRecoveryKey).toBe(recoveryKey);
    const firstKeys = controller.getSnapshot().sessionKeys!;
    expect(firstKeys.isCleared()).toBe(false);

    controller.confirmRecoveryKeySaved();
    expect(controller.getSnapshot().pendingRecoveryKey).toBeNull();

    // 1. User activity at 10m resets 15m timer (so at 16m total it stays unlocked until 25m)
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    controller.recordUserActivity();
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    expect(controller.getSnapshot().status).toBe('unlocked');
    expect(firstKeys.isCleared()).toBe(false);

    // 2. Remaining 9m of inactivity triggers automatic lock and clears keys
    await vi.advanceTimersByTimeAsync(9 * 60 * 1000);
    expect(controller.getSnapshot().status).toBe('locked');
    expect(controller.getSnapshot().sessionKeys).toBeNull();
    expect(firstKeys.isCleared()).toBe(true);

    // 3. Re-unlock and verify manual lock clears keys immediately
    await controller.unlockWithPassword('Lifecycle-Diary-Pass-01!');
    const secondKeys = controller.getSnapshot().sessionKeys!;
    expect(controller.getSnapshot().status).toBe('unlocked');
    controller.lockDiary();
    expect(controller.getSnapshot().status).toBe('locked');
    expect(secondKeys.isCleared()).toBe(true);

    // 4. Re-unlock via recovery key and verify visibility wake past 15m locks immediately
    await controller.unlockWithRecoveryKey(recoveryKey);
    const thirdKeys = controller.getSnapshot().sessionKeys!;
    expect(controller.getSnapshot().status).toBe('unlocked');
    vi.setSystemTime(Date.now() + DIARY_INACTIVITY_LOCK_MS + 1000);
    controller.handleVisibilityWake();
    expect(controller.getSnapshot().status).toBe('locked');
    expect(thirdKeys.isCleared()).toBe(true);

    // 5. Re-unlock and verify tab close clears keys immediately
    await controller.unlockWithPassword('Lifecycle-Diary-Pass-01!');
    const fourthKeys = controller.getSnapshot().sessionKeys!;
    controller.handleTabClose();
    expect(controller.getSnapshot().status).toBe('locked');
    expect(fourthKeys.isCleared()).toBe(true);

    // 6. Re-unlock and verify sign-out (userId -> null) wipes keys & sets unconfigured
    await controller.unlockWithPassword('Lifecycle-Diary-Pass-01!');
    const fifthKeys = controller.getSnapshot().sessionKeys!;
    await controller.syncAuthContext({
      userId: null,
      configured: true,
      isDevPreview: false,
      authLoading: false,
    });
    expect(controller.getSnapshot().status).toBe('unconfigured');
    expect(controller.getSnapshot().sessionKeys).toBeNull();
    expect(fifthKeys.isCleared()).toBe(true);

    controller.dispose();
  }, 30_000);
});
