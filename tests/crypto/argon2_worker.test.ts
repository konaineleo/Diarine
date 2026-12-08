import { describe, expect, it, vi } from 'vitest';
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
  wipeBytes,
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

  it('safely handles detached/transferred ArrayBuffers across wipeBytes and Worker success/failure paths', async () => {
    // 1. wipeBytes skips detached buffers while still zeroizing accessible buffers
    const transferredBuf = new Uint8Array([1, 2, 3, 4]);
    const stillAttachedBuf = new Uint8Array([9, 8, 7, 6]);
    const cloned = structuredClone(transferredBuf, { transfer: [transferredBuf.buffer] });
    expect(cloned).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(transferredBuf.buffer.detached).toBe(true);

    expect(() => wipeBytes(transferredBuf, null, undefined, stillAttachedBuf)).not.toThrow();
    expect(stillAttachedBuf).toEqual(new Uint8Array([0, 0, 0, 0]));

    const salt = generateSalt(16);

    // 2. Real transfer-detaching Worker success path
    let successTerminated = false;
    let transferredRequestCount = 0;
    const transferringSuccessWorker = (): WorkerLike => {
      const msgListeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(type, fn) {
          if (type === 'message') msgListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') msgListeners.delete(fn);
        },
        postMessage(message, transfer) {
          const clonedMsg = structuredClone(message, { transfer }) as Argon2WorkerRequest;
          transferredRequestCount += 1;
          queueMicrotask(() => {
            void executeArgon2WorkerRequest(clonedMsg).then((resp) => {
              const transferBack = resp.ok ? [resp.keyBytes.buffer] : undefined;
              const outResp = structuredClone(resp, { transfer: transferBack });
              for (const fn of msgListeners) {
                fn({ data: outResp });
              }
            });
          });
        },
        terminate() {
          successTerminated = true;
        },
      };
    };

    const derived = await derivePasswordKekBytes(
      'Real-Transfer-Pass-01!',
      salt,
      ARGON2ID_PRESETS.interactive,
      { workerFactory: transferringSuccessWorker },
    );
    expect(transferredRequestCount).toBe(1);
    expect(derived.byteLength).toBe(32);
    expect(successTerminated).toBe(true);

    // 3. Worker error AFTER buffers were transferred/detached (including empty ErrorEvent.message)
    for (const rawMsg of ['Module worker script load failed', '']) {
      let crashedTerminated = false;
      const transferringErrorWorker = (): WorkerLike => {
        const errorListeners = new Set<(ev: unknown) => void>();
        return {
          addEventListener(type, fn) {
            if (type === 'error') errorListeners.add(fn);
          },
          removeEventListener(type, fn) {
            if (type === 'error') errorListeners.delete(fn);
          },
          postMessage(message, transfer) {
            const req = message as Argon2WorkerRequest;
            structuredClone(message, { transfer });
            expect(req.passwordBytes.buffer.detached).toBe(true);
            expect(req.saltBytes.buffer.detached).toBe(true);
            queueMicrotask(() => {
              for (const fn of errorListeners) {
                fn({ message: rawMsg });
              }
            });
          },
          terminate() {
            crashedTerminated = true;
          },
        };
      };

      const expectedText = rawMsg || 'Argon2id worker failed to load or crashed.';
      await expect(
        derivePasswordKekBytes('Real-Transfer-Pass-01!', salt, ARGON2ID_PRESETS.interactive, {
          workerFactory: transferringErrorWorker,
        }),
      ).rejects.toMatchObject({
        code: 'WORKER_ERROR',
        message: expectedText,
      });
      expect(crashedTerminated).toBe(true);
    }

    // 4. Worker messageerror and timeout AFTER buffers were transferred/detached
    let msgErrTerminated = false;
    const transferringMsgErrorWorker = (): WorkerLike => {
      const msgErrListeners = new Set<(ev: unknown) => void>();
      return {
        addEventListener(type, fn) {
          if (type === 'messageerror') msgErrListeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'messageerror') msgErrListeners.delete(fn);
        },
        postMessage(message, transfer) {
          structuredClone(message, { transfer });
          queueMicrotask(() => {
            for (const fn of msgErrListeners) {
              fn({});
            }
          });
        },
        terminate() {
          msgErrTerminated = true;
        },
      };
    };

    await expect(
      derivePasswordKekBytes('Real-Transfer-Pass-01!', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: transferringMsgErrorWorker,
      }),
    ).rejects.toMatchObject({ code: 'WORKER_ERROR' });
    expect(msgErrTerminated).toBe(true);

    let timeoutTerminated = false;
    const transferringHangingWorker = (): WorkerLike => ({
      addEventListener() {},
      removeEventListener() {},
      postMessage(message, transfer) {
        structuredClone(message, { transfer });
      },
      terminate() {
        timeoutTerminated = true;
      },
    });

    await expect(
      derivePasswordKekBytes('Real-Transfer-Pass-01!', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: transferringHangingWorker,
        timeoutMs: 25,
      }),
    ).rejects.toMatchObject({
      code: 'WORKER_ERROR',
      message: 'Argon2id key derivation timed out.',
    });
    expect(timeoutTerminated).toBe(true);

    // 5. Synchronous postMessage failure still wipes non-detached buffers and propagates WORKER_ERROR
    const terminateSpy = vi.fn();
    let capturedRequest: Argon2WorkerRequest | null = null;
    const failingPostWorker = (): WorkerLike => ({
      addEventListener() {},
      removeEventListener() {},
      postMessage(message) {
        capturedRequest = message as Argon2WorkerRequest;
        throw new Error('Clone rejected');
      },
      terminate: terminateSpy,
    });

    await expect(
      derivePasswordKekBytes('Real-Transfer-Pass-01!', salt, ARGON2ID_PRESETS.interactive, {
        workerFactory: failingPostWorker,
      }),
    ).rejects.toMatchObject({
      code: 'WORKER_ERROR',
      message: 'Failed to post derivation task to Argon2id worker.',
    });
    expect(terminateSpy).toHaveBeenCalledTimes(1);
    expect(capturedRequest!.passwordBytes.every((b) => b === 0)).toBe(true);
    expect(capturedRequest!.saltBytes.every((b) => b === 0)).toBe(true);
  }, 15_000);
});
