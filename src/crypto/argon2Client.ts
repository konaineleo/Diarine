import type { Argon2WorkerRequest, Argon2WorkerResponse } from './argon2.worker.ts';
import {
  ARGON2ID_BOUNDS,
  validateArgon2idParams,
  validateKdfSalt,
} from './argon2Params.ts';
import { utf8ToBytes, wipeBytes } from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import type { Argon2idParams, WorkerLike } from './types.ts';

export interface DerivePasswordKekOptions {
  readonly workerFactory?: () => WorkerLike;
  readonly timeoutMs?: number;
}

const DEFAULT_WORKER_TIMEOUT_MS = 60_000;

function createDefaultArgon2Worker(): WorkerLike {
  if (typeof Worker === 'undefined') {
    throw new DiaryCryptoError(
      'UNSUPPORTED_CRYPTO',
      'Web Worker API is unavailable in this environment for Argon2id key derivation.',
    );
  }
  return new Worker(new URL('./argon2.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

function makeRequestId(): string {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `argon2-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Derives a 256-bit wrapping KEK from the user's Diary Password via Argon2id
 * inside a dedicated Web Worker. Fails closed on invalid params or worker failure.
 */
export async function derivePasswordKekBytes(
  diaryPassword: string,
  salt: Uint8Array,
  params: Argon2idParams,
  options: DerivePasswordKekOptions = {},
): Promise<Uint8Array> {
  if (typeof diaryPassword !== 'string' || diaryPassword.length === 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Diary password must be non-empty.');
  }

  validateKdfSalt(salt);
  const validParams = validateArgon2idParams(params);

  const timeoutMs = options.timeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Worker timeout must be positive.');
  }

  const normalizedPassword = diaryPassword.normalize('NFC');
  const passwordBytes = utf8ToBytes(normalizedPassword);
  const saltCopy = new Uint8Array(salt);
  const requestId = makeRequestId();

  let worker: WorkerLike;
  try {
    worker = (options.workerFactory ?? createDefaultArgon2Worker)();
  } catch (err) {
    wipeBytes(passwordBytes, saltCopy);
    if (err instanceof DiaryCryptoError) throw err;
    throw new DiaryCryptoError('WORKER_ERROR', 'Unable to initialize Argon2id worker.', {
      cause: err,
    });
  }

  return await new Promise<Uint8Array>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      try {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.removeEventListener('messageerror', onMessageError);
      } catch {
        // Ignore listener removal errors during error/termination cleanup.
      }
      // Best-effort zeroization: if buffers were already transferred to the worker,
      // their ArrayBuffers are detached in this thread and wipeBytes skips them safely.
      wipeBytes(passwordBytes, saltCopy);
      try {
        worker.terminate();
      } catch {
        // Ignore terminate cleanup errors after settlement.
      }
    };

    const fail = (err: DiaryCryptoError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onMessage = (rawEvent: unknown) => {
      if (settled) return;
      const data =
        rawEvent && typeof rawEvent === 'object' && 'data' in rawEvent
          ? ((rawEvent as { data: unknown }).data as Argon2WorkerResponse)
          : (rawEvent as Argon2WorkerResponse);

      if (!data || typeof data !== 'object' || data.requestId !== requestId) {
        fail(
          new DiaryCryptoError(
            'WORKER_ERROR',
            'Argon2id worker returned an unexpected or mismatched response.',
          ),
        );
        return;
      }

      if (!data.ok) {
        fail(
          new DiaryCryptoError(
            data.code === 'INVALID_PARAMS' ? 'INVALID_PARAMS' : 'WORKER_ERROR',
            data.message || 'Argon2id worker reported an error.',
          ),
        );
        return;
      }

      if (
        !(data.keyBytes instanceof Uint8Array) ||
        data.keyBytes.byteLength !== ARGON2ID_BOUNDS.keyLengthBytes
      ) {
        fail(
          new DiaryCryptoError(
            'WORKER_ERROR',
            'Argon2id worker returned an invalid derived key buffer.',
          ),
        );
        return;
      }

      settled = true;
      const out = new Uint8Array(data.keyBytes);
      wipeBytes(data.keyBytes);
      cleanup();
      resolve(out);
    };

    const onError = (errEvent: unknown) => {
      const rawMessage =
        errEvent &&
        typeof errEvent === 'object' &&
        'message' in errEvent &&
        typeof (errEvent as { message: unknown }).message === 'string'
          ? (errEvent as { message: string }).message.trim()
          : '';
      const msg = rawMessage || 'Argon2id worker failed to load or crashed.';
      fail(new DiaryCryptoError('WORKER_ERROR', msg));
    };

    const onMessageError = () => {
      fail(new DiaryCryptoError('WORKER_ERROR', 'Argon2id worker message deserialization failed.'));
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);

    timer = setTimeout(() => {
      fail(new DiaryCryptoError('WORKER_ERROR', 'Argon2id key derivation timed out.'));
    }, timeoutMs);

    const request: Argon2WorkerRequest = {
      requestId,
      passwordBytes,
      saltBytes: saltCopy,
      params: validParams,
    };

    try {
      worker.postMessage(request, [passwordBytes.buffer, saltCopy.buffer]);
    } catch (err) {
      fail(
        new DiaryCryptoError('WORKER_ERROR', 'Failed to post derivation task to Argon2id worker.', {
          cause: err,
        }),
      );
    }
  });
}
