import { DiaryCryptoError } from './errors.ts';
import type { Argon2idParams, Argon2idPresetName } from './types.ts';

export const ARGON2ID_BOUNDS = {
  minMemoryKiB: 19456, // 19 MiB OWASP floor
  maxMemoryKiB: 131072, // 128 MiB browser ceiling
  minIterations: 2,
  maxIterations: 6,
  minParallelism: 1,
  maxParallelism: 4,
  minSaltBytes: 16,
  maxSaltBytes: 64,
  keyLengthBytes: 32,
} as const;

export const ARGON2ID_PRESETS: Record<Argon2idPresetName, Argon2idParams> = {
  interactive: { m: 19456, t: 2, p: 1 }, // 19 MiB
  standard: { m: 32768, t: 2, p: 1 }, // 32 MiB
  strong: { m: 65536, t: 3, p: 1 }, // 64 MiB
};

/**
 * Validates Argon2id parameters strictly without ever clamping or silently weakening them.
 */
export function validateArgon2idParams(params: Argon2idParams): Argon2idParams {
  if (!params || typeof params !== 'object') {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Argon2id parameters object is required.');
  }

  const { m, t, p } = params;
  if (!Number.isSafeInteger(m) || !Number.isSafeInteger(t) || !Number.isSafeInteger(p)) {
    throw new DiaryCryptoError('INVALID_PARAMS', 'Argon2id parameters must be safe integers.');
  }

  if (m < ARGON2ID_BOUNDS.minMemoryKiB || m > ARGON2ID_BOUNDS.maxMemoryKiB) {
    throw new DiaryCryptoError(
      'INVALID_PARAMS',
      `Argon2id memory cost must be between ${ARGON2ID_BOUNDS.minMemoryKiB} and ${ARGON2ID_BOUNDS.maxMemoryKiB} KiB.`,
    );
  }

  if (t < ARGON2ID_BOUNDS.minIterations || t > ARGON2ID_BOUNDS.maxIterations) {
    throw new DiaryCryptoError(
      'INVALID_PARAMS',
      `Argon2id iterations must be between ${ARGON2ID_BOUNDS.minIterations} and ${ARGON2ID_BOUNDS.maxIterations}.`,
    );
  }

  if (p < ARGON2ID_BOUNDS.minParallelism || p > ARGON2ID_BOUNDS.maxParallelism) {
    throw new DiaryCryptoError(
      'INVALID_PARAMS',
      `Argon2id parallelism must be between ${ARGON2ID_BOUNDS.minParallelism} and ${ARGON2ID_BOUNDS.maxParallelism}.`,
    );
  }

  return { m, t, p };
}

export function validateKdfSalt(salt: Uint8Array): void {
  if (
    !(salt instanceof Uint8Array) ||
    salt.byteLength < ARGON2ID_BOUNDS.minSaltBytes ||
    salt.byteLength > ARGON2ID_BOUNDS.maxSaltBytes
  ) {
    throw new DiaryCryptoError(
      'INVALID_PARAMS',
      `KDF salt must be between ${ARGON2ID_BOUNDS.minSaltBytes} and ${ARGON2ID_BOUNDS.maxSaltBytes} bytes.`,
    );
  }
}
