import { argon2id } from 'hash-wasm';
import {
  ARGON2ID_BOUNDS,
  validateArgon2idParams,
  validateKdfSalt,
} from './argon2Params.ts';
import { wipeBytes } from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';
import type { Argon2idParams } from './types.ts';

export interface Argon2WorkerRequest {
  readonly requestId: string;
  readonly passwordBytes: Uint8Array;
  readonly saltBytes: Uint8Array;
  readonly params: Argon2idParams;
}

export interface Argon2WorkerSuccessResponse {
  readonly requestId: string;
  readonly ok: true;
  readonly keyBytes: Uint8Array;
}

export interface Argon2WorkerErrorResponse {
  readonly requestId: string;
  readonly ok: false;
  readonly code: 'INVALID_PARAMS' | 'WORKER_ERROR';
  readonly message: string;
}

export type Argon2WorkerResponse = Argon2WorkerSuccessResponse | Argon2WorkerErrorResponse;

/**
 * Pure worker request handler exported so tests can exercise the exact worker
 * execution path directly as well as via Web Worker message transport.
 */
export async function executeArgon2WorkerRequest(
  request: Argon2WorkerRequest,
): Promise<Argon2WorkerResponse> {
  const passwordCopy =
    request?.passwordBytes instanceof Uint8Array ? new Uint8Array(request.passwordBytes) : null;
  const saltCopy =
    request?.saltBytes instanceof Uint8Array ? new Uint8Array(request.saltBytes) : null;

  try {
    if (!request || typeof request.requestId !== 'string' || request.requestId.length === 0) {
      throw new DiaryCryptoError('INVALID_PARAMS', 'Worker requestId is missing.');
    }
    if (!passwordCopy || passwordCopy.byteLength === 0) {
      throw new DiaryCryptoError('INVALID_PARAMS', 'Password bytes must be non-empty.');
    }
    if (!saltCopy) {
      throw new DiaryCryptoError('INVALID_PARAMS', 'Salt bytes are required.');
    }

    validateKdfSalt(saltCopy);
    const validParams = validateArgon2idParams(request.params);

    const derived = await argon2id({
      password: passwordCopy,
      salt: saltCopy,
      memorySize: validParams.m,
      iterations: validParams.t,
      parallelism: validParams.p,
      hashLength: ARGON2ID_BOUNDS.keyLengthBytes,
      outputType: 'binary',
    });

    if (!(derived instanceof Uint8Array) || derived.byteLength !== ARGON2ID_BOUNDS.keyLengthBytes) {
      throw new DiaryCryptoError('WORKER_ERROR', 'Argon2id produced invalid output key length.');
    }

    return {
      requestId: request.requestId,
      ok: true,
      keyBytes: derived,
    };
  } catch (err) {
    if (err instanceof DiaryCryptoError && err.code === 'INVALID_PARAMS') {
      return {
        requestId: request?.requestId ?? '',
        ok: false,
        code: 'INVALID_PARAMS',
        message: err.message,
      };
    }
    return {
      requestId: request?.requestId ?? '',
      ok: false,
      code: 'WORKER_ERROR',
      message: err instanceof Error ? err.message : 'Argon2id worker derivation failed.',
    };
  } finally {
    wipeBytes(passwordCopy, saltCopy);
  }
}

interface WorkerGlobalLike {
  addEventListener: (type: 'message', listener: (event: MessageEvent<Argon2WorkerRequest>) => void) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

function isDedicatedWorkerContext(scope: unknown): scope is WorkerGlobalLike {
  return (
    typeof scope === 'object' &&
    scope !== null &&
    typeof (scope as { postMessage?: unknown }).postMessage === 'function' &&
    typeof (scope as { addEventListener?: unknown }).addEventListener === 'function' &&
    typeof (scope as { document?: unknown }).document === 'undefined'
  );
}

if (isDedicatedWorkerContext(globalThis)) {
  const workerScope = globalThis as unknown as WorkerGlobalLike;
  workerScope.addEventListener('message', (event: MessageEvent<Argon2WorkerRequest>) => {
    void executeArgon2WorkerRequest(event.data)
      .then((response) => {
        if (response.ok) {
          workerScope.postMessage(response, [response.keyBytes.buffer]);
        } else {
          workerScope.postMessage(response);
        }
      })
      .catch((err) => {
        try {
          workerScope.postMessage({
            requestId: event?.data?.requestId ?? '',
            ok: false,
            code: 'WORKER_ERROR',
            message: err instanceof Error ? err.message : 'Argon2id worker unexpected failure.',
          });
        } catch {
          // Ignore postMessage failure if worker context is closing
        }
      })
      .finally(() => {
        wipeBytes(event?.data?.passwordBytes, event?.data?.saltBytes);
      });
  });
}
