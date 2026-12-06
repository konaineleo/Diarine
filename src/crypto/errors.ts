export type DiaryCryptoErrorCode =
  | 'UNSUPPORTED_CRYPTO'
  | 'INVALID_KEY'
  | 'INVALID_PARAMS'
  | 'INVALID_FORMAT'
  | 'DECRYPTION_FAILED'
  | 'SIGNATURE_INVALID'
  | 'WORKER_ERROR';

/**
 * Typed error raised by Diarine's client-side cryptographic core.
 * Never embeds secret key material, passwords, or plaintext values.
 */
export class DiaryCryptoError extends Error {
  readonly code: DiaryCryptoErrorCode;

  constructor(code: DiaryCryptoErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DiaryCryptoError';
    this.code = code;
  }
}
