import { bytesToBase64Url, getSubtleCrypto, toArrayBuffer, utf8ToBytes } from './encoding.ts';
import { DiaryCryptoError } from './errors.ts';

function compareUtf16CodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function serializeJcsValue(value: unknown): string {
  if (value === null) return 'null';

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new DiaryCryptoError(
        'INVALID_FORMAT',
        'RFC 8785 JCS rejects non-finite numbers (NaN/Infinity).',
      );
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined || typeof item === 'function' || typeof item === 'symbol'
        ? 'null'
        : serializeJcsValue(item),
    );
    return `[${items.join(',')}]`;
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => {
        const val = record[key];
        return val !== undefined && typeof val !== 'function' && typeof val !== 'symbol';
      })
      .sort(compareUtf16CodeUnits);

    const pairs = keys.map((key) => `${JSON.stringify(key)}:${serializeJcsValue(record[key])}`);
    return `{${pairs.join(',')}}`;
  }

  throw new DiaryCryptoError(
    'INVALID_FORMAT',
    `Unsupported type in canonical JCS serialization: ${typeof value}.`,
  );
}

/**
 * Serializes a JSON value strictly according to RFC 8785 JSON Canonicalization Scheme (JCS).
 */
export function canonicalizeJcs(value: unknown): string {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Top-level JCS value cannot be undefined.');
  }
  return serializeJcsValue(value);
}

export function canonicalizeJcsBytes(value: unknown): Uint8Array {
  return utf8ToBytes(canonicalizeJcs(value));
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const digest = await subtle.digest('SHA-256', toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

export async function sha256Base64Url(bytes: Uint8Array): Promise<string> {
  return bytesToBase64Url(await sha256(bytes));
}
