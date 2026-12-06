import {
  ARGON2ID_PRESETS,
  canonicalizeJcs,
  computeHistoryRecordHash,
  createDmkSessionKeys,
  initializeKeySlots,
  signKeyHistoryRecord,
  unwrapDmkWithPassword,
  unwrapDmkWithRecoveryKey,
  verifyHistoryChain,
  wipeBytes,
  wrapDmkWithPassword,
  type Argon2idParams,
  type DerivePasswordKekOptions,
  type DmkSessionKeys,
  type EncryptedEnvelope,
  type KeyHistoryRecord,
  type PasswordSlot,
  type RecoverySlot,
  type SignedKeyHistoryBody,
} from '../crypto/index.ts';
import { requireSupabase } from './supabase.ts';

export const MIN_DIARY_PASSWORD_LENGTH = 10;

export type KeyManagerErrorCode =
  | 'WEAK_PASSWORD'
  | 'ALREADY_INITIALIZED'
  | 'INCOMPLETE_INITIALIZATION'
  | 'NOT_INITIALIZED'
  | 'CONFLICT'
  | 'HISTORY_TAMPERED'
  | 'INVALID_CREDENTIALS'
  | 'STORE_ERROR';

export class KeyManagerError extends Error {
  readonly code: KeyManagerErrorCode;

  constructor(code: KeyManagerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'KeyManagerError';
    this.code = code;
  }
}

export interface UserEncryptionKeysRow {
  readonly user_id: string;
  readonly history_seq: number;
  readonly dmk_epoch: number;
  readonly pk_sign: string;
  readonly password_slot_version: number;
  readonly kdf_alg: 'argon2id';
  readonly kdf_params: Argon2idParams;
  readonly pw_salt: string;
  readonly wrapped_dmk_pw: EncryptedEnvelope;
  readonly recovery_slot_version: number;
  readonly recovery_kdf_alg: 'hkdf-sha256-v1';
  readonly rk_salt: string;
  readonly wrapped_dmk_rk: EncryptedEnvelope;
}

export interface UserEncryptionKeyHistoryRow {
  readonly user_id: string;
  readonly history_seq: number;
  readonly dmk_epoch: number;
  readonly password_slot_version: number;
  readonly recovery_slot_version: number;
  readonly pk_sign: string;
  readonly prev_pk_sign: string | null;
  readonly prev_record_hash: string | null;
  readonly signed_body: SignedKeyHistoryBody;
  readonly signature: string;
  readonly transition_sig_old: string | null;
}

export interface KeyHistoryCheckpoint {
  readonly userId: string;
  readonly historySeq: number;
  readonly dmkEpoch: number;
  readonly pkSign: string;
  readonly recordHash: string;
}

export interface KeyStoreAdapter {
  fetchKeyState: (userId: string) => Promise<{
    keyRow: UserEncryptionKeysRow | null;
    historyRows: UserEncryptionKeyHistoryRow[];
  }>;
  insertInitialKeyRecord: (params: {
    historyRow: UserEncryptionKeyHistoryRow;
    keyRow: UserEncryptionKeysRow;
  }) => Promise<void>;
  updatePasswordSlotRecord: (params: {
    userId: string;
    expectedPrevSeq: number;
    historyRow: UserEncryptionKeyHistoryRow;
    nextKeyRow: UserEncryptionKeysRow;
  }) => Promise<void>;
}

const CHECKPOINT_STORAGE_PREFIX = 'diarine:e2ee_checkpoint:v1:';

function getCheckpointKey(userId: string): string {
  return `${CHECKPOINT_STORAGE_PREFIX}${userId}`;
}

export function readPublicKeyCheckpoint(userId: string): KeyHistoryCheckpoint | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getCheckpointKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KeyHistoryCheckpoint>;
    if (
      parsed.userId === userId &&
      typeof parsed.historySeq === 'number' &&
      Number.isSafeInteger(parsed.historySeq) &&
      parsed.historySeq >= 1 &&
      typeof parsed.dmkEpoch === 'number' &&
      Number.isSafeInteger(parsed.dmkEpoch) &&
      parsed.dmkEpoch >= 1 &&
      typeof parsed.pkSign === 'string' &&
      parsed.pkSign.length > 0 &&
      typeof parsed.recordHash === 'string' &&
      parsed.recordHash.length > 0
    ) {
      return {
        userId: parsed.userId,
        historySeq: parsed.historySeq,
        dmkEpoch: parsed.dmkEpoch,
        pkSign: parsed.pkSign,
        recordHash: parsed.recordHash,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writePublicKeyCheckpoint(checkpoint: KeyHistoryCheckpoint): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(getCheckpointKey(checkpoint.userId), JSON.stringify(checkpoint));
  } catch {
    // Non-fatal if storage quota is restricted.
  }
}

function isPgConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code: unknown }).code) : '';
  return code === '23505' || code === '40001' || code === 'P0001';
}

export interface AuthoritativeEncryptionSummary {
  readonly status: 'unconfigured' | 'incomplete' | 'configured';
  readonly dmkEpoch: number | null;
  readonly historySeq: number | null;
}

type KeyStateClientLike = Pick<ReturnType<typeof requireSupabase>, 'from'>;

async function fetchKeyStateFromClient(
  client: KeyStateClientLike,
  userId: string,
): Promise<{
  keyRow: UserEncryptionKeysRow | null;
  historyRows: UserEncryptionKeyHistoryRow[];
}> {
  const [keyRes, histRes] = await Promise.all([
    client
      .from('user_encryption_keys')
      .select(
        'user_id, history_seq, dmk_epoch, pk_sign, password_slot_version, kdf_alg, kdf_params, pw_salt, wrapped_dmk_pw, recovery_slot_version, recovery_kdf_alg, rk_salt, wrapped_dmk_rk',
      )
      .eq('user_id', userId)
      .maybeSingle(),
    client
      .from('user_encryption_key_history')
      .select(
        'user_id, history_seq, dmk_epoch, password_slot_version, recovery_slot_version, pk_sign, prev_pk_sign, prev_record_hash, signed_body, signature, transition_sig_old',
      )
      .eq('user_id', userId)
      .order('history_seq', { ascending: true }),
  ]);

  if (keyRes.error) {
    throw new KeyManagerError('STORE_ERROR', 'Unable to read diary encryption key state.', {
      cause: keyRes.error,
    });
  }
  if (histRes.error) {
    throw new KeyManagerError('STORE_ERROR', 'Unable to read diary key history.', {
      cause: histRes.error,
    });
  }

  const historyRows = (histRes.data ?? []).map((row) => ({
    ...row,
    history_seq: Number(row.history_seq),
    dmk_epoch: Number(row.dmk_epoch),
    password_slot_version: Number(row.password_slot_version),
    recovery_slot_version: Number(row.recovery_slot_version),
  })) as UserEncryptionKeyHistoryRow[];

  const keyRow = keyRes.data
    ? ({
        ...keyRes.data,
        history_seq: Number(keyRes.data.history_seq),
        dmk_epoch: Number(keyRes.data.dmk_epoch),
        password_slot_version: Number(keyRes.data.password_slot_version),
        recovery_slot_version: Number(keyRes.data.recovery_slot_version),
      } as UserEncryptionKeysRow)
    : null;

  return { keyRow, historyRows };
}

/**
 * Inspects the authoritative server encryption tables (`user_encryption_keys` and
 * `user_encryption_key_history`) for `userId` without trusting caller booleans.
 */
export async function inspectAccountEncryptionSummary(
  client: KeyStateClientLike,
  userId: string,
): Promise<AuthoritativeEncryptionSummary> {
  const { keyRow, historyRows } = await fetchKeyStateFromClient(client, userId);
  if (!keyRow && historyRows.length === 0) {
    return { status: 'unconfigured', dmkEpoch: null, historySeq: null };
  }
  if (!keyRow && historyRows.length > 0) {
    return { status: 'incomplete', dmkEpoch: null, historySeq: null };
  }
  return {
    status: 'configured',
    dmkEpoch: keyRow!.dmk_epoch,
    historySeq: keyRow!.history_seq,
  };
}

export function createSupabaseKeyStore(): KeyStoreAdapter {
  return {
    async fetchKeyState(userId: string) {
      return await fetchKeyStateFromClient(requireSupabase(), userId);
    },

    async insertInitialKeyRecord({ historyRow, keyRow }) {
      const client = requireSupabase();
      const { error } = await client.rpc('init_user_encryption_keys', {
        p_pk_sign: keyRow.pk_sign,
        p_kdf_alg: keyRow.kdf_alg,
        p_kdf_params: keyRow.kdf_params,
        p_pw_salt: keyRow.pw_salt,
        p_wrapped_dmk_pw: keyRow.wrapped_dmk_pw,
        p_recovery_kdf_alg: keyRow.recovery_kdf_alg,
        p_rk_salt: keyRow.rk_salt,
        p_wrapped_dmk_rk: keyRow.wrapped_dmk_rk,
        p_signed_body: historyRow.signed_body,
        p_signature: historyRow.signature,
      });

      if (error) {
        if (isPgConflictError(error)) {
          throw new KeyManagerError(
            'CONFLICT',
            'Encryption keys were already initialized by another session.',
            { cause: error },
          );
        }
        throw new KeyManagerError('STORE_ERROR', 'Failed to initialize diary encryption keys.', {
          cause: error,
        });
      }
    },

    async updatePasswordSlotRecord({ expectedPrevSeq, historyRow, nextKeyRow }) {
      const client = requireSupabase();
      const { error } = await client.rpc('rotate_password_slot', {
        p_expected_prev_seq: expectedPrevSeq,
        p_next_password_slot_version: nextKeyRow.password_slot_version,
        p_kdf_alg: nextKeyRow.kdf_alg,
        p_kdf_params: nextKeyRow.kdf_params,
        p_pw_salt: nextKeyRow.pw_salt,
        p_wrapped_dmk_pw: nextKeyRow.wrapped_dmk_pw,
        p_prev_record_hash: historyRow.prev_record_hash,
        p_signed_body: historyRow.signed_body,
        p_signature: historyRow.signature,
      });

      if (error) {
        if (isPgConflictError(error)) {
          throw new KeyManagerError(
            'CONFLICT',
            'Another key change occurred concurrently. Please refresh and try again.',
            { cause: error },
          );
        }
        throw new KeyManagerError('STORE_ERROR', 'Failed to update diary password wrapper.', {
          cause: error,
        });
      }
    },
  };
}

export function validateDiaryPassword(diaryPassword: string): void {
  if (typeof diaryPassword !== 'string' || diaryPassword.length < MIN_DIARY_PASSWORD_LENGTH) {
    throw new KeyManagerError(
      'WEAK_PASSWORD',
      `Diary Password must be at least ${MIN_DIARY_PASSWORD_LENGTH} characters long.`,
    );
  }
  if (!/\S/.test(diaryPassword)) {
    throw new KeyManagerError('WEAK_PASSWORD', 'Diary Password cannot be only whitespace.');
  }
}

function toCryptoHistoryRecord(row: UserEncryptionKeyHistoryRow): KeyHistoryRecord {
  return {
    userId: row.user_id,
    historySeq: Number(row.history_seq),
    dmkEpoch: Number(row.dmk_epoch),
    passwordSlotVersion: Number(row.password_slot_version),
    recoverySlotVersion: Number(row.recovery_slot_version),
    pkSign: row.pk_sign,
    prevPkSign: row.prev_pk_sign,
    prevRecordHash: row.prev_record_hash,
    signedBody: row.signed_body,
    signature: row.signature,
    transitionSigOld: row.transition_sig_old,
  };
}

function extractPasswordSlot(keyRow: UserEncryptionKeysRow): PasswordSlot {
  return {
    passwordSlotVersion: keyRow.password_slot_version,
    kdfAlg: keyRow.kdf_alg,
    kdfParams: keyRow.kdf_params,
    pwSalt: keyRow.pw_salt,
    wrappedDmkPw: keyRow.wrapped_dmk_pw,
  };
}

function extractRecoverySlot(keyRow: UserEncryptionKeysRow): RecoverySlot {
  return {
    recoverySlotVersion: keyRow.recovery_slot_version,
    recoveryKdfAlg: keyRow.recovery_kdf_alg,
    rkSalt: keyRow.rk_salt,
    wrappedDmkRk: keyRow.wrapped_dmk_rk,
  };
}

export function sameJsonValue(a: unknown, b: unknown): boolean {
  try {
    return canonicalizeJcs(a) === canonicalizeJcs(b);
  } catch {
    return false;
  }
}

/**
 * Verifies cryptographic integrity of the full key-history chain, ensures the
 * authoritative user_encryption_keys row matches the latest signed record, and checks
 * monotonicity against any pinned local public checkpoint.
 */
export async function verifyServerKeyState(params: {
  userId: string;
  keyRow: UserEncryptionKeysRow | null;
  historyRows: UserEncryptionKeyHistoryRow[];
}): Promise<{ latestRecord: KeyHistoryRecord; latestRecordHash: string }> {
  const { userId, keyRow, historyRows } = params;

  if (!keyRow && historyRows.length === 0) {
    throw new KeyManagerError('NOT_INITIALIZED', 'Diary encryption is not set up yet.');
  }
  if (!keyRow && historyRows.length > 0) {
    throw new KeyManagerError(
      'INCOMPLETE_INITIALIZATION',
      'Incomplete key initialization detected on the server without an active key record.',
    );
  }
  if (!keyRow || historyRows.length === 0) {
    throw new KeyManagerError(
      'HISTORY_TAMPERED',
      'Key history is missing for this account.',
    );
  }

  const cryptoRecords = historyRows.map(toCryptoHistoryRecord);
  const chainCheck = await verifyHistoryChain(cryptoRecords, userId);
  if (!chainCheck.valid) {
    throw new KeyManagerError(
      'HISTORY_TAMPERED',
      `Key history verification failed: ${chainCheck.reason}`,
    );
  }

  const latest = chainCheck.latest;
  const body = latest.signedBody;

  const tipMatches =
    keyRow.user_id === userId &&
    keyRow.history_seq === latest.historySeq &&
    keyRow.dmk_epoch === latest.dmkEpoch &&
    keyRow.pk_sign === latest.pkSign &&
    keyRow.password_slot_version === body.password_slot.password_slot_version &&
    keyRow.kdf_alg === body.password_slot.kdf_alg &&
    sameJsonValue(keyRow.kdf_params, body.password_slot.kdf_params) &&
    keyRow.pw_salt === body.password_slot.pw_salt &&
    sameJsonValue(keyRow.wrapped_dmk_pw, body.password_slot.wrapped_dmk_pw) &&
    keyRow.recovery_slot_version === body.recovery_slot.recovery_slot_version &&
    keyRow.recovery_kdf_alg === body.recovery_slot.recovery_kdf_alg &&
    keyRow.rk_salt === body.recovery_slot.rk_salt &&
    sameJsonValue(keyRow.wrapped_dmk_rk, body.recovery_slot.wrapped_dmk_rk);

  if (!tipMatches) {
    throw new KeyManagerError(
      'HISTORY_TAMPERED',
      'Server encryption key record does not match the latest signed history entry.',
    );
  }

  const checkpoint = readPublicKeyCheckpoint(userId);
  if (checkpoint) {
    if (latest.historySeq < checkpoint.historySeq) {
      throw new KeyManagerError(
        'HISTORY_TAMPERED',
        'Key history rollback detected relative to this device checkpoint.',
      );
    }
    const pinnedRow = cryptoRecords.find((r) => r.historySeq === checkpoint.historySeq);
    if (!pinnedRow) {
      throw new KeyManagerError(
        'HISTORY_TAMPERED',
        'Previously verified key history record is missing.',
      );
    }
    const pinnedHash = await computeHistoryRecordHash(pinnedRow.signedBody);
    if (
      pinnedRow.pkSign !== checkpoint.pkSign ||
      pinnedRow.dmkEpoch !== checkpoint.dmkEpoch ||
      pinnedHash !== checkpoint.recordHash
    ) {
      throw new KeyManagerError(
        'HISTORY_TAMPERED',
        'Key history diverges from previously verified device checkpoint.',
      );
    }
  }

  const latestRecordHash = await computeHistoryRecordHash(latest.signedBody);
  return { latestRecord: latest, latestRecordHash };
}

export async function inspectAccountKeyStatus(
  userId: string,
  store: KeyStoreAdapter,
): Promise<'unconfigured' | 'locked' | 'incomplete'> {
  const { keyRow, historyRows } = await store.fetchKeyState(userId);
  if (!keyRow && historyRows.length === 0) return 'unconfigured';
  if (!keyRow && historyRows.length > 0) return 'incomplete';
  return 'locked';
}

export interface SetupKeyManagerResult {
  readonly keyRow: UserEncryptionKeysRow;
  readonly historyRow: UserEncryptionKeyHistoryRow;
  readonly recoveryKeyFormatted: string;
  readonly sessionKeys: DmkSessionKeys;
}

export async function setupInitialDiaryKeys(params: {
  userId: string;
  diaryPassword: string;
  store: KeyStoreAdapter;
  kdfParams?: Argon2idParams;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<SetupKeyManagerResult> {
  validateDiaryPassword(params.diaryPassword);

  // Check current server state before doing expensive key derivation
  const existing = await params.store.fetchKeyState(params.userId);
  if (existing.keyRow) {
    throw new KeyManagerError('ALREADY_INITIALIZED', 'Diary encryption is already set up.');
  }
  if (existing.historyRows.length > 0) {
    throw new KeyManagerError(
      'INCOMPLETE_INITIALIZATION',
      'An incomplete key history already exists on the server.',
    );
  }

  const kdfParams = params.kdfParams ?? ARGON2ID_PRESETS.standard;
  const init = await initializeKeySlots({
    userId: params.userId,
    diaryPassword: params.diaryPassword,
    kdfParams,
    workerOptions: params.workerOptions,
  });

  let dmkBytes: Uint8Array | null = null;
  try {
    // Ephemerally unwrap DMK to sign initial history record #1 and hydrate memory session
    dmkBytes = await unwrapDmkWithRecoveryKey({
      userId: params.userId,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      slot: init.recoverySlot,
      recoveryKey: init.recoveryKeyFormatted,
    });

    const signedBody: SignedKeyHistoryBody = {
      user_id: params.userId,
      history_seq: 1,
      dmk_epoch: 1,
      pk_sign: init.pkSign,
      prev_pk_sign: null,
      prev_record_hash: null,
      password_slot: {
        password_slot_version: init.passwordSlot.passwordSlotVersion,
        kdf_alg: init.passwordSlot.kdfAlg,
        kdf_params: init.passwordSlot.kdfParams,
        pw_salt: init.passwordSlot.pwSalt,
        wrapped_dmk_pw: init.passwordSlot.wrappedDmkPw,
      },
      recovery_slot: {
        recovery_slot_version: init.recoverySlot.recoverySlotVersion,
        recovery_kdf_alg: init.recoverySlot.recoveryKdfAlg,
        rk_salt: init.recoverySlot.rkSalt,
        wrapped_dmk_rk: init.recoverySlot.wrappedDmkRk,
      },
    };

    const signedRecord = await signKeyHistoryRecord({
      body: signedBody,
      dmk: dmkBytes,
    });

    const historyRow: UserEncryptionKeyHistoryRow = {
      user_id: params.userId,
      history_seq: signedRecord.historySeq,
      dmk_epoch: signedRecord.dmkEpoch,
      password_slot_version: signedRecord.passwordSlotVersion,
      recovery_slot_version: signedRecord.recoverySlotVersion,
      pk_sign: signedRecord.pkSign,
      prev_pk_sign: signedRecord.prevPkSign,
      prev_record_hash: signedRecord.prevRecordHash,
      signed_body: signedRecord.signedBody,
      signature: signedRecord.signature,
      transition_sig_old: signedRecord.transitionSigOld,
    };

    const keyRow: UserEncryptionKeysRow = {
      user_id: params.userId,
      history_seq: 1,
      dmk_epoch: 1,
      pk_sign: init.pkSign,
      password_slot_version: init.passwordSlot.passwordSlotVersion,
      kdf_alg: init.passwordSlot.kdfAlg,
      kdf_params: init.passwordSlot.kdfParams,
      pw_salt: init.passwordSlot.pwSalt,
      wrapped_dmk_pw: init.passwordSlot.wrappedDmkPw,
      recovery_slot_version: init.recoverySlot.recoverySlotVersion,
      recovery_kdf_alg: init.recoverySlot.recoveryKdfAlg,
      rk_salt: init.recoverySlot.rkSalt,
      wrapped_dmk_rk: init.recoverySlot.wrappedDmkRk,
    };

    await params.store.insertInitialKeyRecord({ historyRow, keyRow });

    const sessionKeys = await createDmkSessionKeys(dmkBytes, params.userId, 1);
    const recordHash = await computeHistoryRecordHash(signedBody);
    writePublicKeyCheckpoint({
      userId: params.userId,
      historySeq: 1,
      dmkEpoch: 1,
      pkSign: init.pkSign,
      recordHash,
    });

    return {
      keyRow,
      historyRow,
      recoveryKeyFormatted: init.recoveryKeyFormatted,
      sessionKeys,
    };
  } finally {
    wipeBytes(dmkBytes);
  }
}

export async function unlockDiaryWithPassword(params: {
  userId: string;
  diaryPassword: string;
  store: KeyStoreAdapter;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<{ sessionKeys: DmkSessionKeys; keyRow: UserEncryptionKeysRow }> {
  const { keyRow, historyRows } = await params.store.fetchKeyState(params.userId);
  const { latestRecord, latestRecordHash } = await verifyServerKeyState({
    userId: params.userId,
    keyRow,
    historyRows,
  });
  const verifiedKeyRow = keyRow!;

  let dmkBytes: Uint8Array | null = null;
  try {
    dmkBytes = await unwrapDmkWithPassword({
      userId: params.userId,
      dmkEpoch: verifiedKeyRow.dmk_epoch,
      pkSign: verifiedKeyRow.pk_sign,
      slot: extractPasswordSlot(verifiedKeyRow),
      diaryPassword: params.diaryPassword,
      workerOptions: params.workerOptions,
    });

    const sessionKeys = await createDmkSessionKeys(
      dmkBytes,
      params.userId,
      verifiedKeyRow.dmk_epoch,
    );
    writePublicKeyCheckpoint({
      userId: params.userId,
      historySeq: latestRecord.historySeq,
      dmkEpoch: latestRecord.dmkEpoch,
      pkSign: latestRecord.pkSign,
      recordHash: latestRecordHash,
    });

    return { sessionKeys, keyRow: verifiedKeyRow };
  } catch (err) {
    if (err instanceof KeyManagerError) throw err;
    throw new KeyManagerError(
      'INVALID_CREDENTIALS',
      'Incorrect Diary Password. Please check and try again.',
      { cause: err },
    );
  } finally {
    wipeBytes(dmkBytes);
  }
}

export async function unlockDiaryWithRecoveryKey(params: {
  userId: string;
  recoveryKey: string;
  store: KeyStoreAdapter;
}): Promise<{ sessionKeys: DmkSessionKeys; keyRow: UserEncryptionKeysRow }> {
  const { keyRow, historyRows } = await params.store.fetchKeyState(params.userId);
  const { latestRecord, latestRecordHash } = await verifyServerKeyState({
    userId: params.userId,
    keyRow,
    historyRows,
  });
  const verifiedKeyRow = keyRow!;

  let dmkBytes: Uint8Array | null = null;
  try {
    dmkBytes = await unwrapDmkWithRecoveryKey({
      userId: params.userId,
      dmkEpoch: verifiedKeyRow.dmk_epoch,
      pkSign: verifiedKeyRow.pk_sign,
      slot: extractRecoverySlot(verifiedKeyRow),
      recoveryKey: params.recoveryKey,
    });

    const sessionKeys = await createDmkSessionKeys(
      dmkBytes,
      params.userId,
      verifiedKeyRow.dmk_epoch,
    );
    writePublicKeyCheckpoint({
      userId: params.userId,
      historySeq: latestRecord.historySeq,
      dmkEpoch: latestRecord.dmkEpoch,
      pkSign: latestRecord.pkSign,
      recordHash: latestRecordHash,
    });

    return { sessionKeys, keyRow: verifiedKeyRow };
  } catch (err) {
    if (err instanceof KeyManagerError) throw err;
    throw new KeyManagerError(
      'INVALID_CREDENTIALS',
      'Invalid Recovery Key. Please verify every group and try again.',
      { cause: err },
    );
  } finally {
    wipeBytes(dmkBytes);
  }
}

/**
 * Re-wraps the password slot after authenticating with either the current Diary Password
 * or the Recovery Key, keeping DMK and the Recovery Key wrapper completely untouched.
 */
export async function changeDiaryPassword(params: {
  userId: string;
  unlockWith:
    | { type: 'password'; diaryPassword: string }
    | { type: 'recoveryKey'; recoveryKey: string };
  newDiaryPassword: string;
  newKdfParams?: Argon2idParams;
  store: KeyStoreAdapter;
  workerOptions?: DerivePasswordKekOptions;
}): Promise<{ nextKeyRow: UserEncryptionKeysRow; sessionKeys: DmkSessionKeys }> {
  validateDiaryPassword(params.newDiaryPassword);

  const { keyRow, historyRows } = await params.store.fetchKeyState(params.userId);
  const { latestRecordHash } = await verifyServerKeyState({
    userId: params.userId,
    keyRow,
    historyRows,
  });
  const currentKeyRow = keyRow!;
  const currentPwSlot = extractPasswordSlot(currentKeyRow);
  const currentRkSlot = extractRecoverySlot(currentKeyRow);

  let dmkBytes: Uint8Array | null = null;
  try {
    try {
      dmkBytes =
        params.unlockWith.type === 'password'
          ? await unwrapDmkWithPassword({
              userId: params.userId,
              dmkEpoch: currentKeyRow.dmk_epoch,
              pkSign: currentKeyRow.pk_sign,
              slot: currentPwSlot,
              diaryPassword: params.unlockWith.diaryPassword,
              workerOptions: params.workerOptions,
            })
          : await unwrapDmkWithRecoveryKey({
              userId: params.userId,
              dmkEpoch: currentKeyRow.dmk_epoch,
              pkSign: currentKeyRow.pk_sign,
              slot: currentRkSlot,
              recoveryKey: params.unlockWith.recoveryKey,
            });
    } catch (err) {
      if (err instanceof KeyManagerError) throw err;
      throw new KeyManagerError(
        'INVALID_CREDENTIALS',
        'Current unlock credential could not verify ownership. Existing keys are unchanged.',
        { cause: err },
      );
    }

    // Wrap the existing DMK under the new Diary Password once (no duplicate Argon2id run)
    const nextPasswordSlot = await wrapDmkWithPassword({
      dmk: dmkBytes,
      userId: params.userId,
      dmkEpoch: currentKeyRow.dmk_epoch,
      pkSign: currentKeyRow.pk_sign,
      passwordSlotVersion: currentPwSlot.passwordSlotVersion + 1,
      diaryPassword: params.newDiaryPassword,
      kdfParams: params.newKdfParams ?? currentPwSlot.kdfParams,
      workerOptions: params.workerOptions,
    });

    const nextSeq = currentKeyRow.history_seq + 1;
    const nextSignedBody: SignedKeyHistoryBody = {
      user_id: params.userId,
      history_seq: nextSeq,
      dmk_epoch: currentKeyRow.dmk_epoch,
      pk_sign: currentKeyRow.pk_sign,
      prev_pk_sign: null,
      prev_record_hash: latestRecordHash,
      password_slot: {
        password_slot_version: nextPasswordSlot.passwordSlotVersion,
        kdf_alg: nextPasswordSlot.kdfAlg,
        kdf_params: nextPasswordSlot.kdfParams,
        pw_salt: nextPasswordSlot.pwSalt,
        wrapped_dmk_pw: nextPasswordSlot.wrappedDmkPw,
      },
      recovery_slot: {
        recovery_slot_version: currentRkSlot.recoverySlotVersion,
        recovery_kdf_alg: currentRkSlot.recoveryKdfAlg,
        rk_salt: currentRkSlot.rkSalt,
        wrapped_dmk_rk: currentRkSlot.wrappedDmkRk,
      },
    };

    const nextSignedRecord = await signKeyHistoryRecord({
      body: nextSignedBody,
      dmk: dmkBytes,
    });

    const nextHistoryRow: UserEncryptionKeyHistoryRow = {
      user_id: params.userId,
      history_seq: nextSignedRecord.historySeq,
      dmk_epoch: nextSignedRecord.dmkEpoch,
      password_slot_version: nextSignedRecord.passwordSlotVersion,
      recovery_slot_version: nextSignedRecord.recoverySlotVersion,
      pk_sign: nextSignedRecord.pkSign,
      prev_pk_sign: nextSignedRecord.prevPkSign,
      prev_record_hash: nextSignedRecord.prevRecordHash,
      signed_body: nextSignedRecord.signedBody,
      signature: nextSignedRecord.signature,
      transition_sig_old: nextSignedRecord.transitionSigOld,
    };

    const nextKeyRow: UserEncryptionKeysRow = {
      ...currentKeyRow,
      history_seq: nextSeq,
      password_slot_version: nextPasswordSlot.passwordSlotVersion,
      kdf_alg: nextPasswordSlot.kdfAlg,
      kdf_params: nextPasswordSlot.kdfParams,
      pw_salt: nextPasswordSlot.pwSalt,
      wrapped_dmk_pw: nextPasswordSlot.wrappedDmkPw,
    };

    await params.store.updatePasswordSlotRecord({
      userId: params.userId,
      expectedPrevSeq: currentKeyRow.history_seq,
      historyRow: nextHistoryRow,
      nextKeyRow,
    });

    const sessionKeys = await createDmkSessionKeys(
      dmkBytes,
      params.userId,
      currentKeyRow.dmk_epoch,
    );
    const nextHash = await computeHistoryRecordHash(nextSignedBody);
    writePublicKeyCheckpoint({
      userId: params.userId,
      historySeq: nextSeq,
      dmkEpoch: currentKeyRow.dmk_epoch,
      pkSign: currentKeyRow.pk_sign,
      recordHash: nextHash,
    });

    return { nextKeyRow, sessionKeys };
  } finally {
    wipeBytes(dmkBytes);
  }
}
