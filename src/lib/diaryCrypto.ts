import {
  AES_GCM_IV_BYTES,
  AES_GCM_TAG_BYTES,
  canonicalizeJcsBytes,
  computeTranslationSourceIntegrityHmac,
  decryptJsonWithAad,
  DiaryCryptoError,
  encryptJsonWithAad,
  generateAesGcmIv,
  getSubtleCrypto,
  toArrayBuffer,
  utf8ToBytes,
  bytesToHex,
  type DmkSessionKeys,
  type EncryptedEnvelope,
} from '../crypto/index.ts';
import type {
  EncryptedMediaMetadata,
  EntryTranslation,
  InputMode,
  TranslationTargetLanguage,
} from '../types/database.ts';
import { computeContentHash } from './hash.ts';

export const DIARY_E2EE_VERSION = 1 as const;
const MEDIA_FRAME_MAGIC = new Uint8Array([0x44, 0x52, 0x4e, 0x45]); // "DRNE"
const MEDIA_FRAME_VERSION = 1;
const MEDIA_HEADER_BYTES = MEDIA_FRAME_MAGIC.byteLength + 1 + AES_GCM_IV_BYTES; // 17 bytes

export interface DiaryE2eeContext {
  readonly e2eeEnabled?: boolean;
  readonly sessionKeys?: DmkSessionKeys | null;
}

export interface DiaryEntryEncryptedPayload {
  readonly v: 1;
  readonly title: string | null;
  readonly content: string;
  readonly spoken_language: string;
  readonly input_mode: InputMode;
  readonly mood_id: string | null;
  readonly is_favorite: boolean;
  readonly is_pinned: boolean;
  readonly tags: string[];
  readonly audio_duration_seconds: number | null;
  readonly media_metadata: Record<string, EncryptedMediaMetadata>;
}

export interface EntryTranslationEncryptedPayload {
  readonly v: 1;
  readonly target_language: TranslationTargetLanguage;
  readonly source_language: string;
  readonly source_content_hash: string;
  readonly translated_text: string;
  readonly provider: string;
}

export interface RawEncryptedTranslationRow {
  readonly id: string;
  readonly entry_id: string;
  readonly user_id: string;
  readonly encryption_version: number;
  readonly dmk_epoch: number | null;
  readonly target_language: TranslationTargetLanguage | null;
  readonly target_language_hmac: string | null;
  readonly source_language: string | null;
  readonly source_content_hash: string | null;
  readonly translated_text: string | null;
  readonly provider: string | null;
  readonly ciphertext: string | null;
  readonly iv: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function normalizeTagNames(tagNames: readonly string[]): string[] {
  return Array.from(
    new Set(
      tagNames
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 30),
    ),
  );
}

/**
 * Ensures an unlocked DMK session is present in RAM, un-cleared, and bound to `userId`.
 * Fails closed whenever the diary is locked or belongs to another account.
 */
export function assertUnlockedSessionKeys(
  sessionKeys: DmkSessionKeys | null | undefined,
  userId: string,
  actionDescription = 'access encrypted diary data',
): DmkSessionKeys {
  if (!sessionKeys || sessionKeys.isCleared()) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      `Diary is locked. Unlock your diary with your Diary Password or Recovery Key to ${actionDescription}.`,
    );
  }
  if (sessionKeys.userId !== userId) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      'Active diary unlock session does not match the signed-in account.',
    );
  }
  return sessionKeys;
}

export function assertMatchingDmkEpoch(
  sessionKeys: DmkSessionKeys,
  rowEpoch: number | null | undefined,
): number {
  if (!Number.isSafeInteger(rowEpoch) || (rowEpoch ?? 0) < 1) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Encrypted record is missing a valid dmk_epoch.');
  }
  if (rowEpoch !== sessionKeys.dmkEpoch) {
    throw new DiaryCryptoError(
      'INVALID_KEY',
      `Encrypted record epoch (${rowEpoch}) does not match unlocked session epoch (${sessionKeys.dmkEpoch}).`,
    );
  }
  return rowEpoch!;
}

export function buildDiaryEntryAad(params: {
  userId: string;
  entryId: string;
  dmkEpoch: number;
  encryptionVersion?: number;
}) {
  return {
    alg: 'AES-256-GCM',
    dmk_epoch: params.dmkEpoch,
    domain: 'diarine-entry-v1',
    encryption_version: params.encryptionVersion ?? DIARY_E2EE_VERSION,
    entry_id: params.entryId,
    user_id: params.userId,
  } as const;
}

export function buildEntryTranslationAad(params: {
  userId: string;
  entryId: string;
  dmkEpoch: number;
  targetLanguageHmac: string;
  encryptionVersion?: number;
}) {
  return {
    alg: 'AES-256-GCM',
    dmk_epoch: params.dmkEpoch,
    domain: 'diarine-translation-v1',
    encryption_version: params.encryptionVersion ?? DIARY_E2EE_VERSION,
    entry_id: params.entryId,
    target_language_hmac: params.targetLanguageHmac,
    user_id: params.userId,
  } as const;
}

export function buildDiaryMediaAad(params: {
  userId: string;
  entryId: string;
  dmkEpoch: number;
  storagePath: string;
  kind: 'photo' | 'audio';
  mimeType: string;
}) {
  return {
    alg: 'AES-256-GCM',
    dmk_epoch: params.dmkEpoch,
    domain: 'diarine-media-v1',
    entry_id: params.entryId,
    media_kind: params.kind,
    mime_type: params.mimeType,
    storage_path: params.storagePath,
    user_id: params.userId,
  } as const;
}

export function buildEncryptedMediaPath(
  userId: string,
  entryId: string,
  txOrBatchId: string,
  mediaId: string = crypto.randomUUID(),
): string {
  return `${userId}/enc/${entryId}/${txOrBatchId}/${mediaId}.bin`;
}

export async function encryptDiaryEntryPayload(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  payload: Omit<DiaryEntryEncryptedPayload, 'v'>;
}): Promise<{ envelope: EncryptedEnvelope; dmkEpoch: number }> {
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'save encrypted diary entries',
  );
  const fullPayload: DiaryEntryEncryptedPayload = {
    v: 1,
    title: params.payload.title?.trim() ? params.payload.title.trim() : null,
    content: params.payload.content,
    spoken_language: params.payload.spoken_language,
    input_mode: params.payload.input_mode,
    mood_id: params.payload.mood_id || null,
    is_favorite: Boolean(params.payload.is_favorite),
    is_pinned: Boolean(params.payload.is_pinned),
    tags: normalizeTagNames(params.payload.tags ?? []),
    audio_duration_seconds: params.payload.audio_duration_seconds ?? null,
    media_metadata: params.payload.media_metadata ?? {},
  };

  const envelope = await encryptJsonWithAad({
    key: keys.recordKey,
    value: fullPayload,
    aad: buildDiaryEntryAad({
      userId: params.userId,
      entryId: params.entryId,
      dmkEpoch: keys.dmkEpoch,
    }),
  });

  return { envelope, dmkEpoch: keys.dmkEpoch };
}

export async function decryptDiaryEntryPayload(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  dmkEpoch: number | null | undefined;
  encryptionVersion: number;
  iv: string | null | undefined;
  ciphertext: string | null | undefined;
}): Promise<DiaryEntryEncryptedPayload> {
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'read encrypted diary entries',
  );
  const epoch = assertMatchingDmkEpoch(keys, params.dmkEpoch);

  if (params.encryptionVersion !== DIARY_E2EE_VERSION) {
    throw new DiaryCryptoError(
      'INVALID_FORMAT',
      `Unsupported diary encryption_version (${params.encryptionVersion}).`,
    );
  }
  if (!params.iv || !params.ciphertext) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Encrypted diary entry is missing ciphertext or iv.');
  }

  const decrypted = await decryptJsonWithAad<DiaryEntryEncryptedPayload>({
    key: keys.recordKey,
    envelope: {
      v: 1,
      iv: params.iv,
      ciphertext: params.ciphertext,
    },
    aad: buildDiaryEntryAad({
      userId: params.userId,
      entryId: params.entryId,
      dmkEpoch: epoch,
      encryptionVersion: params.encryptionVersion,
    }),
  });

  if (
    !decrypted ||
    decrypted.v !== 1 ||
    typeof decrypted.content !== 'string' ||
    typeof decrypted.spoken_language !== 'string' ||
    (decrypted.input_mode !== 'voice' && decrypted.input_mode !== 'text')
  ) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Decrypted diary payload is malformed.');
  }

  return {
    v: 1,
    title: typeof decrypted.title === 'string' ? decrypted.title : null,
    content: decrypted.content,
    spoken_language: decrypted.spoken_language,
    input_mode: decrypted.input_mode,
    mood_id: typeof decrypted.mood_id === 'string' ? decrypted.mood_id : null,
    is_favorite: Boolean(decrypted.is_favorite),
    is_pinned: Boolean(decrypted.is_pinned),
    tags: Array.isArray(decrypted.tags) ? normalizeTagNames(decrypted.tags) : [],
    audio_duration_seconds:
      typeof decrypted.audio_duration_seconds === 'number'
        ? decrypted.audio_duration_seconds
        : null,
    media_metadata:
      decrypted.media_metadata && typeof decrypted.media_metadata === 'object'
        ? decrypted.media_metadata
        : {},
  };
}

/**
 * Encrypts raw photo/audio bytes into an authenticated binary frame:
 *   4B magic ("DRNE") || 1B version (0x01) || 12B random IV || AES-256-GCM ciphertext+tag
 */
export async function encryptMediaBytes(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  storagePath: string;
  kind: 'photo' | 'audio';
  mimeType: string;
  plaintextBytes: Uint8Array;
}): Promise<Uint8Array> {
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'encrypt private diary media',
  );
  if (!(params.plaintextBytes instanceof Uint8Array)) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Media payload must be binary bytes.');
  }

  const subtle = getSubtleCrypto();
  const iv = generateAesGcmIv();
  const aadBytes = canonicalizeJcsBytes(
    buildDiaryMediaAad({
      userId: params.userId,
      entryId: params.entryId,
      dmkEpoch: keys.dmkEpoch,
      storagePath: params.storagePath,
      kind: params.kind,
      mimeType: params.mimeType,
    }),
  );

  const encrypted = new Uint8Array(
    await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aadBytes),
        tagLength: AES_GCM_TAG_BYTES * 8,
      },
      keys.recordKey,
      toArrayBuffer(params.plaintextBytes),
    ),
  );

  const frame = new Uint8Array(MEDIA_HEADER_BYTES + encrypted.byteLength);
  frame.set(MEDIA_FRAME_MAGIC, 0);
  frame[MEDIA_FRAME_MAGIC.byteLength] = MEDIA_FRAME_VERSION;
  frame.set(iv, MEDIA_FRAME_MAGIC.byteLength + 1);
  frame.set(encrypted, MEDIA_HEADER_BYTES);
  return frame;
}

export async function decryptMediaBytes(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  dmkEpoch: number;
  storagePath: string;
  kind: 'photo' | 'audio';
  mimeType: string;
  encryptedFrame: Uint8Array;
}): Promise<Uint8Array> {
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'decrypt private diary media',
  );
  const epoch = assertMatchingDmkEpoch(keys, params.dmkEpoch);

  if (
    !(params.encryptedFrame instanceof Uint8Array) ||
    params.encryptedFrame.byteLength < MEDIA_HEADER_BYTES + AES_GCM_TAG_BYTES
  ) {
    throw new DiaryCryptoError('DECRYPTION_FAILED', 'Encrypted media frame is truncated.');
  }

  for (let i = 0; i < MEDIA_FRAME_MAGIC.byteLength; i += 1) {
    if (params.encryptedFrame[i] !== MEDIA_FRAME_MAGIC[i]) {
      throw new DiaryCryptoError('INVALID_FORMAT', 'Encrypted media header is invalid.');
    }
  }
  if (params.encryptedFrame[MEDIA_FRAME_MAGIC.byteLength] !== MEDIA_FRAME_VERSION) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Unsupported encrypted media frame version.');
  }

  const ivOffset = MEDIA_FRAME_MAGIC.byteLength + 1;
  const iv = params.encryptedFrame.subarray(ivOffset, ivOffset + AES_GCM_IV_BYTES);
  const ciphertext = params.encryptedFrame.subarray(MEDIA_HEADER_BYTES);

  const aadBytes = canonicalizeJcsBytes(
    buildDiaryMediaAad({
      userId: params.userId,
      entryId: params.entryId,
      dmkEpoch: epoch,
      storagePath: params.storagePath,
      kind: params.kind,
      mimeType: params.mimeType,
    }),
  );

  const subtle = getSubtleCrypto();
  try {
    const plaintext = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aadBytes),
        tagLength: AES_GCM_TAG_BYTES * 8,
      },
      keys.recordKey,
      toArrayBuffer(ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch (err) {
    throw new DiaryCryptoError('DECRYPTION_FAILED', 'Unable to authenticate encrypted media.', {
      cause: err,
    });
  }
}

export async function encryptMediaBlob(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  storagePath: string;
  kind: 'photo' | 'audio';
  blob: Blob;
  resolvedMimeType?: string;
}): Promise<{ encryptedBlob: Blob; mimeType: string }> {
  const mimeType =
    params.resolvedMimeType ||
    params.blob.type ||
    (params.kind === 'audio' ? 'audio/webm' : 'image/jpeg');
  const raw = new Uint8Array(await params.blob.arrayBuffer());
  const frame = await encryptMediaBytes({
    sessionKeys: params.sessionKeys,
    userId: params.userId,
    entryId: params.entryId,
    storagePath: params.storagePath,
    kind: params.kind,
    mimeType,
    plaintextBytes: raw,
  });
  return {
    encryptedBlob: new Blob([toArrayBuffer(frame)], { type: 'application/octet-stream' }),
    mimeType,
  };
}

export async function decryptMediaBlob(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  dmkEpoch: number;
  storagePath: string;
  kind: 'photo' | 'audio';
  mimeType: string;
  encryptedBlob: Blob;
}): Promise<Blob> {
  const encryptedFrame = new Uint8Array(await params.encryptedBlob.arrayBuffer());
  const plaintext = await decryptMediaBytes({
    sessionKeys: params.sessionKeys,
    userId: params.userId,
    entryId: params.entryId,
    dmkEpoch: params.dmkEpoch,
    storagePath: params.storagePath,
    kind: params.kind,
    mimeType: params.mimeType,
    encryptedFrame,
  });
  return new Blob([toArrayBuffer(plaintext)], { type: params.mimeType });
}

/**
 * Domain-separated keyed HMAC for E2EE entry_translations.target_language_hmac.
 * Scoped to `(entry_id, target_language)` so uniqueness per entry works while
 * target languages stay unlinkable across different entries.
 */
export async function computeTranslationTargetLanguageHmac(
  sessionKeys: DmkSessionKeys | null | undefined,
  userId: string,
  entryId: string,
  targetLanguage: TranslationTargetLanguage,
): Promise<string> {
  const keys = assertUnlockedSessionKeys(
    sessionKeys,
    userId,
    'compute translation target language key',
  );
  const subtle = getSubtleCrypto();
  const normalizedTarget = targetLanguage.trim().toLowerCase();
  const input = utf8ToBytes(`diarine:entry-translation-target:v1:${entryId}:${normalizedTarget}`);
  const mac = await subtle.sign('HMAC', keys.sourceIntegrityHmacKey, toArrayBuffer(input));
  return `tl1:${bytesToHex(new Uint8Array(mac))}`;
}

export async function computeEffectiveTranslationSourceHash(params: {
  isEncryptedEntry: boolean;
  sourceText: string;
  userId?: string;
  sessionKeys?: DmkSessionKeys | null;
}): Promise<string> {
  if (!params.isEncryptedEntry) {
    return await computeContentHash(params.sourceText);
  }
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId ?? params.sessionKeys?.userId ?? '',
    'compute translation source integrity digest',
  );
  return await computeTranslationSourceIntegrityHmac(keys.sourceIntegrityHmacKey, params.sourceText);
}

export async function encryptEntryTranslationPayload(params: {
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
  entryId: string;
  targetLanguage: TranslationTargetLanguage;
  sourceLanguage: string;
  sourceContentHash: string;
  translatedText: string;
  provider: string;
}): Promise<{
  targetLanguageHmac: string;
  envelope: EncryptedEnvelope;
  dmkEpoch: number;
}> {
  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'encrypt private translation',
  );
  const targetLanguageHmac = await computeTranslationTargetLanguageHmac(
    keys,
    params.userId,
    params.entryId,
    params.targetLanguage,
  );
  const payload: EntryTranslationEncryptedPayload = {
    v: 1,
    target_language: params.targetLanguage,
    source_language: params.sourceLanguage,
    source_content_hash: params.sourceContentHash,
    translated_text: params.translatedText,
    provider: params.provider,
  };
  const envelope = await encryptJsonWithAad({
    key: keys.recordKey,
    value: payload,
    aad: buildEntryTranslationAad({
      userId: params.userId,
      entryId: params.entryId,
      dmkEpoch: keys.dmkEpoch,
      targetLanguageHmac,
    }),
  });
  return {
    targetLanguageHmac,
    envelope,
    dmkEpoch: keys.dmkEpoch,
  };
}

export async function decryptEntryTranslationRow(params: {
  row: RawEncryptedTranslationRow;
  sessionKeys: DmkSessionKeys | null | undefined;
  userId: string;
}): Promise<EntryTranslation> {
  const { row } = params;
  if (row.encryption_version === 0) {
    if (!row.target_language || !row.source_language || !row.source_content_hash || !row.translated_text || !row.provider) {
      throw new DiaryCryptoError('INVALID_FORMAT', 'Plaintext translation row is missing fields.');
    }
    return {
      id: row.id,
      entry_id: row.entry_id,
      user_id: row.user_id,
      source_language: row.source_language,
      target_language: row.target_language,
      source_content_hash: row.source_content_hash,
      translated_text: row.translated_text,
      provider: row.provider,
      created_at: row.created_at,
      updated_at: row.updated_at,
      encryption_version: 0,
      dmk_epoch: null,
      target_language_hmac: null,
    };
  }

  const keys = assertUnlockedSessionKeys(
    params.sessionKeys,
    params.userId,
    'read encrypted translations',
  );
  const epoch = assertMatchingDmkEpoch(keys, row.dmk_epoch);
  if (row.encryption_version !== DIARY_E2EE_VERSION) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Unsupported translation encryption version.');
  }
  if (!row.target_language_hmac || !row.iv || !row.ciphertext) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Encrypted translation row is incomplete.');
  }

  const decrypted = await decryptJsonWithAad<EntryTranslationEncryptedPayload>({
    key: keys.recordKey,
    envelope: {
      v: 1,
      iv: row.iv,
      ciphertext: row.ciphertext,
    },
    aad: buildEntryTranslationAad({
      userId: row.user_id,
      entryId: row.entry_id,
      dmkEpoch: epoch,
      targetLanguageHmac: row.target_language_hmac,
      encryptionVersion: row.encryption_version,
    }),
  });

  if (
    !decrypted ||
    decrypted.v !== 1 ||
    !decrypted.target_language ||
    typeof decrypted.translated_text !== 'string' ||
    typeof decrypted.source_language !== 'string' ||
    typeof decrypted.source_content_hash !== 'string' ||
    typeof decrypted.provider !== 'string'
  ) {
    throw new DiaryCryptoError('INVALID_FORMAT', 'Decrypted translation payload is malformed.');
  }

  const expectedHmac = await computeTranslationTargetLanguageHmac(
    keys,
    row.user_id,
    row.entry_id,
    decrypted.target_language,
  );
  if (expectedHmac !== row.target_language_hmac) {
    throw new DiaryCryptoError(
      'DECRYPTION_FAILED',
      'Translation target-language HMAC verification failed.',
    );
  }

  return {
    id: row.id,
    entry_id: row.entry_id,
    user_id: row.user_id,
    source_language: decrypted.source_language,
    target_language: decrypted.target_language,
    source_content_hash: decrypted.source_content_hash,
    translated_text: decrypted.translated_text,
    provider: decrypted.provider,
    created_at: row.created_at,
    updated_at: row.updated_at,
    encryption_version: row.encryption_version,
    dmk_epoch: epoch,
    target_language_hmac: row.target_language_hmac,
  };
}
