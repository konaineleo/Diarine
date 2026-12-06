export interface Argon2idParams {
  /** Memory cost in kibibytes (KiB). */
  readonly m: number;
  /** Iteration count (time cost). */
  readonly t: number;
  /** Parallelism lanes. */
  readonly p: number;
}

export type Argon2idPresetName = 'interactive' | 'standard' | 'strong';

export type HkdfDomain =
  | 'record-encryption'
  | 'tag-lookup'
  | 'translation-language'
  | 'source-integrity'
  | 'ed25519-seed'
  | 'recovery-wrap';

export interface EncryptedEnvelope {
  readonly v: 1;
  /** Base64url-encoded 96-bit AES-GCM initialization vector. */
  readonly iv: string;
  /** Base64url-encoded AES-GCM ciphertext concatenated with 128-bit auth tag. */
  readonly ciphertext: string;
}

export interface PasswordWrapAad {
  readonly alg: 'AES-256-GCM';
  readonly dmk_epoch: number;
  readonly domain: 'diarine-keywrap-pw';
  readonly kdf_alg: 'argon2id';
  readonly kdf_params: Argon2idParams;
  readonly password_slot_version: number;
  readonly pk_sign: string;
  readonly pw_salt: string;
  readonly user_id: string;
}

export interface RecoveryWrapAad {
  readonly alg: 'AES-256-GCM';
  readonly dmk_epoch: number;
  readonly domain: 'diarine-keywrap-rk';
  readonly pk_sign: string;
  readonly recovery_kdf_alg: 'hkdf-sha256-v1';
  readonly recovery_slot_version: number;
  readonly rk_salt: string;
  readonly user_id: string;
}

export interface PasswordSlot {
  readonly passwordSlotVersion: number;
  readonly kdfAlg: 'argon2id';
  readonly kdfParams: Argon2idParams;
  /** Base64url-encoded random salt (>= 16 bytes). */
  readonly pwSalt: string;
  readonly wrappedDmkPw: EncryptedEnvelope;
}

export interface RecoverySlot {
  readonly recoverySlotVersion: number;
  readonly recoveryKdfAlg: 'hkdf-sha256-v1';
  /** Base64url-encoded random salt (>= 16 bytes). */
  readonly rkSalt: string;
  readonly wrappedDmkRk: EncryptedEnvelope;
}

export interface SignedKeyHistoryBody {
  readonly dmk_epoch: number;
  readonly history_seq: number;
  readonly password_slot: {
    readonly kdf_alg: 'argon2id';
    readonly kdf_params: Argon2idParams;
    readonly password_slot_version: number;
    readonly pw_salt: string;
    readonly wrapped_dmk_pw: EncryptedEnvelope;
  };
  readonly pk_sign: string;
  readonly prev_pk_sign: string | null;
  readonly prev_record_hash: string | null;
  readonly recovery_slot: {
    readonly recovery_kdf_alg: 'hkdf-sha256-v1';
    readonly recovery_slot_version: number;
    readonly rk_salt: string;
    readonly wrapped_dmk_rk: EncryptedEnvelope;
  };
  readonly user_id: string;
}

export interface KeyHistoryRecord {
  readonly userId: string;
  readonly historySeq: number;
  readonly dmkEpoch: number;
  readonly passwordSlotVersion: number;
  readonly recoverySlotVersion: number;
  readonly pkSign: string;
  readonly prevPkSign: string | null;
  readonly prevRecordHash: string | null;
  readonly signedBody: SignedKeyHistoryBody;
  readonly signature: string;
  readonly transitionSigOld: string | null;
}

export interface DmkSessionKeys {
  readonly userId: string;
  readonly dmkEpoch: number;
  readonly recordKey: CryptoKey;
  readonly tagLookupHmacKey: CryptoKey;
  readonly translationLangKey: CryptoKey;
  readonly sourceIntegrityHmacKey: CryptoKey;
  /** Releases references to session keys in memory. */
  clear: () => void;
  readonly isCleared: () => boolean;
}

export interface WorkerLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  addEventListener: (
    type: 'message' | 'error' | 'messageerror',
    listener: (event: unknown) => void,
  ) => void;
  removeEventListener: (
    type: 'message' | 'error' | 'messageerror',
    listener: (event: unknown) => void,
  ) => void;
  terminate: () => void;
}
