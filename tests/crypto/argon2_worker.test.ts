import { describe, expect, it } from 'vitest';
import {
  executeArgon2WorkerRequest,
  type Argon2WorkerRequest,
} from '../../src/crypto/argon2.worker.ts';
import {
  ARGON2ID_PRESETS,
  bytesToHex,
  derivePasswordKekBytes,
  generateSalt,
  validateArgon2idParams,
  validateKdfSalt,
  type WorkerLike,
} from '../../src/crypto/index.ts';

function createInProcessTestWorker(): WorkerLike {
  const listeners: Record<string, Set<(ev: unknown) => void>> = {
    message: new Set(),
    error: new Set(),
    messageerror: new Set(),
  };

  return {
    addEventListener(type, fn) {
      listeners[type]?.add(fn);
    },
    removeEventListener(type, fn) {
      listeners[type]?.delete(fn);
    },
    postMessage(message) {
      queueMicrotask(() => {
        void executeArgon2WorkerRequest(message as Argon2WorkerRequest).then((resp) => {
          for (const fn of listeners.message) {
            fn({ data: resp });
          }
        });
      });
    },
    terminate() {
      // no-op in mock
    },
  };
}

describe('Argon2id parameter validation & Web Worker error handling', () => {
  it('enforces exact min/max boundaries and validates approved presets without silent clamping', () => {
    // Approved presets
    expect(validateArgon2idParams(ARGON2ID_PRESETS.interactive)).toEqual({
      m: 19456,
      t: 2,
      p: 1,
    });
    expect(validateArgon2idParams(ARGON2ID_PRESETS.standard)).toEqual({
      m: 32768,
      t: 2,
      p: 1,
    });
    expect(validateArgon2idParams(ARGON2ID_PRESETS.strong)).toEqual({
      m: 65536,
      t: 3,
      p: 1,
    });

    // Exact inclusive bounds pass
    expect(validateArgon2idParams({ m: 19456, t: 2, p: 1 })).toEqual({ m: 19456, t: 2, p: 1 });
    expect(validateArgon2idParams({ m: 131072, t: 6, p: 4 })).toEqual({ m: 131072, t: 6, p: 4 });

    // 1 below / 1 above exact bounds reject strictly
    expect(() => validateArgon2idParams({ m: 19455, t: 2, p: 1 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 131073, t: 2, p: 1 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 32768, t: 1, p: 1 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 32768, t: 7, p: 1 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 32768, t: 2, p: 0 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 32768, t: 2, p: 5 })).toThrowError();
    expect(() => validateArgon2idParams({ m: 32768.5, t: 2, p: 1 })).toThrowError();

    // Salt boundaries
    expect(() => validateKdfSalt(new Uint8Array(16))).not.toThrow();
    expect(() => validateKdfSalt(new Uint8Array(64))).not.toThrow();
    expect(() => validateKdfSalt(new Uint8Array(15))).toThrowError();
    expect(() => validateKdfSalt(new Uint8Array(65))).toThrowError();
  });

  it('derives deterministic 256-bit KEK through worker protocol', async () => {
    const salt = generateSalt(16);
    const k1 = await derivePasswordKekBytes(
      'Correct-Horse-Diary-Password!',
      salt,
      ARGON2ID_PRESETS.interactive,
      { workerFactory: createInProcessTestWorker },
    );
    const k2 = await derivePasswordKekBytes(
      'Correct-Horse-Diary-Password!',
      salt,
      ARGON2ID_PRESETS.interactive,
      { workerFactory: createInProcessTestWorker },
    );
    const kDiff = await derivePasswordKekBytes(
      'Different-Password',
      salt,
      ARGON2ID_PRESETS.interactive,
      { workerFactory: createInProcessTestWorker },
    );

    expect(k1.byteLength).toBe(32);
    expect(bytesToHex(k1)).toBe(bytesToHex(k2));
    expect(bytesToHex(k1)).not.toBe(bytesToHex(kDiff));
  }, 15_000);

  it('fails closed on worker crashes, malformed responses, and timeouts', async () => {
    const salt = generateSalt(16);

    // 1. Worker error event
    const crashingWorker = (): WorkerLike => {
      const errorListeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(type, fn) {
          if (type === 'error') errorListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'error') errorListeners.delete(fn);
        },
        postMessage() {
          queueMicrotask(() => {
            for (const fn of errorListeners) {
              fn({ message: 'Out of WASM memory' });
            }
          });
        },
        terminate() {},
      };
    };

    await expect(
      derivePasswordKekBytes('pass', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: crashingWorker,
      }),
    ).rejects.toMatchObject({ code: 'WORKER_ERROR' });

    // 2. Mismatched requestId / invalid key length response
    const malformedWorker = (): WorkerLike => {
      const msgListeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(type, fn) {
          if (type === 'message') msgListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') msgListeners.delete(fn);
        },
        postMessage(req) {
          const { requestId } = req as Argon2WorkerRequest;
          queueMicrotask(() => {
            for (const fn of msgListeners) {
              fn({ data: { requestId, ok: true, keyBytes: new Uint8Array(16) } });
            }
          });
        },
        terminate() {},
      };
    };

    await expect(
      derivePasswordKekBytes('pass', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: malformedWorker,
      }),
    ).rejects.toMatchObject({ code: 'WORKER_ERROR' });

    // 3. Timeout
    const hangingWorker = (): WorkerLike => ({
      addEventListener() {},
      removeEventListener() {},
      postMessage() {},
      terminate() {},
    });

    await expect(
      derivePasswordKekBytes('pass', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: hangingWorker,
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({ code: 'WORKER_ERROR' });
  });
});
