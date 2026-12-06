import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDmkSessionKeys,
  generateDiaryMasterKey,
  type DmkSessionKeys,
} from '../../src/crypto/index.ts';
import type { DiaryLockStatus } from '../../src/contexts/useDiaryLock.ts';
import {
  DEV_PREVIEW_USER_ID,
  setDevPreviewActive,
} from '../../src/lib/devPreviewStore.ts';

const {
  authState,
  lockState,
  toastFn,
  navigateFn,
  paramsState,
  fetchEntryByIdMock,
  fetchMoodsMock,
  saveDiaryEntryUiMock,
  resolveDiaryMediaUiMock,
} = vi.hoisted(() => ({
  authState: {
    user: { id: 'user-e2ee-ui' } as { id: string } | null,
    configured: true,
    isDevPreview: false,
  },
  lockState: {
    status: 'unlocked' as DiaryLockStatus,
    sessionKeys: null as DmkSessionKeys | null,
  },
  toastFn: vi.fn(),
  navigateFn: vi.fn(),
  paramsState: { id: 'entry-legacy-ui' },
  fetchEntryByIdMock: vi.fn(),
  fetchMoodsMock: vi.fn(),
  saveDiaryEntryUiMock: vi.fn(),
  resolveDiaryMediaUiMock: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  Link: ({
    to,
    children,
    ...rest
  }: {
    to: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href: to, ...rest }, children),
  useParams: () => paramsState,
  useNavigate: () => navigateFn,
}));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => authState,
}));

vi.mock('../../src/contexts/useDiaryLock', () => ({
  useDiaryLock: () => lockState,
}));

vi.mock('../../src/contexts/ToastContext', () => ({
  useToast: () => ({ toast: toastFn }),
}));

vi.mock('../../src/components/ui/AppShell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'app-shell' }, children),
}));

vi.mock('../../src/components/diary/EntryTranslationPanel', () => ({
  EntryTranslationPanel: () => null,
}));

vi.mock('../../src/components/community/ShareThoughtModal', () => ({
  ShareThoughtModal: () => null,
}));

vi.mock('../../src/lib/diaryService', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/lib/diaryService.ts')>();
  return {
    ...actual,
    fetchDiaryEntryById: (...args: Parameters<typeof actual.fetchDiaryEntryById>) =>
      fetchEntryByIdMock.getMockImplementation()
        ? fetchEntryByIdMock(...args)
        : actual.fetchDiaryEntryById(...args),
    fetchMoods: (...args: Parameters<typeof actual.fetchMoods>) =>
      fetchMoodsMock.getMockImplementation()
        ? fetchMoodsMock(...args)
        : Promise.resolve([]),
    resolveDiaryEntryMedia: (...args: Parameters<typeof actual.resolveDiaryEntryMedia>) =>
      resolveDiaryMediaUiMock.getMockImplementation()
        ? resolveDiaryMediaUiMock(...args)
        : actual.resolveDiaryEntryMedia(...args),
    saveDiaryEntry: (...args: Parameters<typeof actual.saveDiaryEntry>) =>
      saveDiaryEntryUiMock.getMockImplementation()
        ? saveDiaryEntryUiMock(...args)
        : actual.saveDiaryEntry(...args),
  };
});

import {
  publishThought,
  saveDiaryEntry,
  toggleDiaryFavorite,
  toggleDiaryPinned,
  upsertEntryTranslation,
} from '../../src/lib/diaryService.ts';
import { migrateSingleLegacyEntry } from '../../src/lib/diaryMigrationService.ts';
import { DiaryEntryPage } from '../../src/pages/DiaryEntryPage.tsx';

type RowRecord = Record<string, unknown>;

class FakeDbHarness {
  diary_entries: RowRecord[] = [];
  tags: RowRecord[] = [];
  entry_tags: RowRecord[] = [];
  entry_translations: RowRecord[] = [];
  voice_recordings: RowRecord[] = [];
  public_thoughts: RowRecord[] = [];
  user_encryption_keys: RowRecord[] = [];
  user_encryption_key_history: RowRecord[] = [];
  moods: RowRecord[] = [];
  storageObjects = new Map<string, { bytes: Uint8Array; contentType: string }>();

  authenticatedUserId: string | null = null;
  failKeyLookup = false;
  failNextInsertTable: string | null = null;
  failNextUpdateTable: string | null = null;

  seedE2eeUser(userId: string, dmkEpoch = 1) {
    this.user_encryption_keys = this.user_encryption_keys.filter((r) => r.user_id !== userId);
    this.user_encryption_key_history = this.user_encryption_key_history.filter(
      (r) => r.user_id !== userId,
    );
    this.user_encryption_keys.push({
      user_id: userId,
      history_seq: 1,
      dmk_epoch: dmkEpoch,
    });
    this.user_encryption_key_history.push({
      user_id: userId,
      history_seq: 1,
      dmk_epoch: dmkEpoch,
    });
  }

  seedIncompleteUser(userId: string) {
    this.user_encryption_keys = this.user_encryption_keys.filter((r) => r.user_id !== userId);
    this.user_encryption_key_history.push({
      user_id: userId,
      history_seq: 1,
      dmk_epoch: 1,
    });
  }

  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  hydrateEntry(row: RowRecord): RowRecord {
    const out = this.clone(row);
    out.mood = null;
    out.entry_tags = this.entry_tags
      .filter((et) => et.entry_id === row.id)
      .map((et) => ({
        tag: this.clone(this.tags.find((t) => t.id === et.tag_id) ?? null),
      }));
    return out;
  }

  asClient() {
    return buildFakeDbClient(this);
  }
}

function buildFakeDbClient(db: FakeDbHarness) {
  const nowIso = () => new Date().toISOString();

    const tables: Record<string, RowRecord[]> = {
      diary_entries: db.diary_entries,
      tags: db.tags,
      entry_tags: db.entry_tags,
      entry_translations: db.entry_translations,
      voice_recordings: db.voice_recordings,
      public_thoughts: db.public_thoughts,
      user_encryption_keys: db.user_encryption_keys,
      user_encryption_key_history: db.user_encryption_key_history,
      moods: db.moods,
    };

    const storage = {
      from(_bucket: string) {
        return {
          async upload(path: string, file: Blob, opts?: { contentType?: string }) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            db.storageObjects.set(path, {
              bytes,
              contentType: opts?.contentType ?? 'application/octet-stream',
            });
            return { error: null };
          },
          async download(path: string) {
            const stored = db.storageObjects.get(path);
            if (!stored) return { data: null, error: new Error(`Not found: ${path}`) };
            return {
              data: new Blob([stored.bytes.slice()], { type: stored.contentType }),
              error: null,
            };
          },
          async remove(paths: string[]) {
            for (const p of paths) db.storageObjects.delete(p);
            return { error: null };
          },
          async createSignedUrl(path: string) {
            return { data: { signedUrl: `https://signed.local/${path}` }, error: null };
          },
        };
      },
    };

    const from = (tableName: string) => {
      const filters: Array<(r: RowRecord) => boolean> = [];
      let mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
      let payload: unknown = null;
      let wantSingle: 'none' | 'maybe' | 'single' = 'none';
      let onConflict = '';

      const execute = async (): Promise<{ data: unknown; error: Error | null }> => {
        if (
          db.failKeyLookup &&
          (tableName === 'user_encryption_keys' || tableName === 'user_encryption_key_history')
        ) {
          return { data: null, error: new Error('Simulated key state read failure') };
        }

        const table = tables[tableName];
        if (!table) throw new Error(`Unsupported mock table ${tableName}`);

        if (mode === 'insert') {
          if (db.failNextInsertTable === tableName) {
            db.failNextInsertTable = null;
            return { data: null, error: new Error(`Simulated insert error on ${tableName}`) };
          }
          const items = (Array.isArray(payload) ? payload : [payload]) as RowRecord[];
          const inserted: RowRecord[] = [];
          for (const raw of items) {
            const row: RowRecord = {
              id: raw.id ?? crypto.randomUUID(),
              created_at: raw.created_at ?? nowIso(),
              updated_at: raw.updated_at ?? nowIso(),
              ...(tableName === 'diary_entries'
                ? {
                    encryption_version: 0,
                    dmk_epoch: null,
                    migration_state: 'plaintext',
                    migration_tx_id: null,
                    pending_legacy_media: [],
                    ciphertext: null,
                    iv: null,
                  }
                : {}),
              ...db.clone(raw),
            };
            table.push(row);
            inserted.push(db.clone(row));
          }
          if (wantSingle === 'single') return { data: inserted[0], error: null };
          return { data: inserted, error: null };
        }

        if (mode === 'update') {
          if (db.failNextUpdateTable === tableName) {
            db.failNextUpdateTable = null;
            return { data: null, error: new Error(`Simulated update error on ${tableName}`) };
          }
          const matched = table.filter((r) => filters.every((fn) => fn(r)));
          const patch = db.clone(payload as RowRecord);
          for (const row of matched) {
            Object.assign(row, patch, { updated_at: nowIso() });
          }
          return { data: null, error: null };
        }

        if (mode === 'upsert') {
          const item = db.clone(payload as RowRecord);
          const conflictCols = onConflict.split(',').map((s) => s.trim()).filter(Boolean);
          const existing = table.find((r) => conflictCols.every((c) => r[c] === item[c]));
          if (existing) {
            Object.assign(existing, item, { updated_at: nowIso() });
            return { data: db.clone(existing), error: null };
          }
          const created = {
            id: crypto.randomUUID(),
            created_at: nowIso(),
            updated_at: nowIso(),
            encryption_version: 0,
            dmk_epoch: null,
            ...item,
          };
          table.push(created);
          return { data: db.clone(created), error: null };
        }

        if (mode === 'delete') {
          const remaining = table.filter((r) => !filters.every((fn) => fn(r)));
          table.length = 0;
          table.push(...remaining);
          return { data: null, error: null };
        }

        const matched = table
          .filter((r) => filters.every((fn) => fn(r)))
          .map((r) => (tableName === 'diary_entries' ? db.hydrateEntry(r) : db.clone(r)));
        if (wantSingle === 'maybe') return { data: matched[0] ?? null, error: null };
        if (wantSingle === 'single') {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: new Error('Row not found') };
        }
        return { data: matched, error: null };
      };

      const builder = {
        select() {
          if (mode === 'select') mode = 'select';
          return builder;
        },
        insert(data: unknown) {
          mode = 'insert';
          payload = data;
          return builder;
        },
        update(data: unknown) {
          mode = 'update';
          payload = data;
          return builder;
        },
        upsert(data: unknown, opts?: { onConflict?: string }) {
          mode = 'upsert';
          payload = data;
          onConflict = opts?.onConflict ?? '';
          return builder;
        },
        delete() {
          mode = 'delete';
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        order() {
          return builder;
        },
        maybeSingle() {
          wantSingle = 'maybe';
          return execute();
        },
        single() {
          wantSingle = 'single';
          return execute();
        },
        then<TResult1 = { data: unknown; error: Error | null }, TResult2 = never>(
          onfulfilled?: ((value: { data: unknown; error: Error | null }) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return execute().then(onfulfilled, onrejected);
        },
      };

      return builder;
    };

    const rpc = async (fnName: string, args: Record<string, unknown>) => {
      if (fnName === 'migrate_entry_to_e2ee') {
        const entry = db.diary_entries.find((e) => e.id === args.p_entry_id);
        if (!entry) return { data: null, error: new Error('Entry not found') };
        Object.assign(entry, {
          encryption_version: 1,
          dmk_epoch: args.p_dmk_epoch,
          ciphertext: args.p_ciphertext,
          iv: args.p_iv,
          title: null,
          content: null,
          spoken_language: null,
          input_mode: null,
          mood_id: null,
          migration_state: 'encrypted',
          migration_tx_id: args.p_migration_tx_id,
          updated_at: nowIso(),
        });
        return {
          data: {
            entry_id: entry.id,
            migration_state: 'encrypted',
            migration_tx_id: args.p_migration_tx_id,
          },
          error: null,
        };
      }
      throw new Error(`Unsupported rpc ${fnName}`);
    };

    const auth =
      db.authenticatedUserId !== null
        ? {
            getSession: async () => ({
              data: {
                session: db.authenticatedUserId
                  ? { user: { id: db.authenticatedUserId } }
                  : null,
              },
              error: null,
            }),
          }
        : undefined;

    return {
      from,
      storage,
      rpc,
    ...(auth ? { auth } : {}),
  } as unknown as Parameters<typeof saveDiaryEntry>[1];
}

class FakeElement {
  nodeType = 1;
  tagName: string;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  ownerDocument: unknown;
  textContent = '';
  type = '';
  value = '';
  checked = false;
  disabled = false;
  selected = false;

  get options() {
    return walkElements(this, (el) => el.tagName === 'OPTION');
  }

  constructor(tagName: string, ownerDocument: unknown) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  appendChild(child: FakeElement) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement) {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }
  insertBefore(newNode: FakeElement, refNode: FakeElement | null) {
    newNode.parentNode = this;
    if (!refNode) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
    return newNode;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

function collectText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as {
    nodeType?: number;
    nodeValue?: string;
    textContent?: string;
    children?: unknown[];
  };
  if (rec.nodeType === 3) return rec.nodeValue ?? '';
  if ((rec.children?.length ?? 0) === 0 && rec.textContent) {
    return rec.textContent;
  }
  let out = '';
  for (const c of rec.children ?? []) {
    out += collectText(c);
  }
  return out;
}

function walkElements(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const results: FakeElement[] = [];
  const visit = (node: FakeElement) => {
    if (node.nodeType === 1 && predicate(node)) results.push(node);
    for (const child of node.children ?? []) visit(child);
  };
  visit(root);
  return results;
}

function getReactProps(el: FakeElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

function installMinimalDom() {
  class FakeHTMLIFrameElement {}
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    sessionStorage: fakeStorage,
    localStorage: fakeStorage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeDocument: Record<string, unknown> = {
    nodeType: 9,
    defaultView: fakeWindow,
    createElement: (tag: string) => new FakeElement(tag, fakeDocument),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag, fakeDocument),
    createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text, data: text }),
    createComment: (text: string) => ({ nodeType: 8, nodeValue: text, data: text }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  fakeWindow.document = fakeDocument;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  return { fakeWindow, fakeDocument };
}

describe('Phase 5.4 — MEDIUM-2: Plaintext v0 Write Prevention & Legacy Edit Warning', () => {
  const userPlain = '11111111-1111-4111-8111-111111111111';
  const userE2ee = '22222222-2222-4222-8222-222222222222';
  const userOther = '33333333-3333-4333-8333-333333333333';

  let savedDescriptors: Array<[object, PropertyKey, PropertyDescriptor | undefined]>;
  let rootsToUnmount: Root[];

  function saveDescriptor(target: object, key: PropertyKey) {
    savedDescriptors.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  }

  beforeEach(() => {
    rootsToUnmount = [];
    savedDescriptors = [];
    for (const key of ['IS_REACT_ACT_ENVIRONMENT', 'window', 'document']) {
      saveDescriptor(globalThis, key);
    }
    fetchEntryByIdMock.mockReset();
    fetchMoodsMock.mockReset();
    saveDiaryEntryUiMock.mockReset();
    resolveDiaryMediaUiMock.mockReset();
    toastFn.mockReset();
    navigateFn.mockReset();
  });

  afterEach(async () => {
    for (const root of rootsToUnmount) {
      await act(async () => {
        root.unmount();
      });
    }
    setDevPreviewActive(false);
    for (let i = savedDescriptors.length - 1; i >= 0; i -= 1) {
      const [target, key, desc] = savedDescriptors[i];
      if (desc) Object.defineProperty(target, key, desc);
      else delete (target as Record<PropertyKey, unknown>)[key];
    }
    vi.restoreAllMocks();
  });

  it('1. allows unconfigured users to create plaintext v0 entries cleanly', async () => {
    const db = new FakeDbHarness();
    const client = db.asClient();

    const saved = await saveDiaryEntry(
      {
        userId: userPlain,
        title: 'Standard Unencrypted Title',
        content: 'Unconfigured user note',
        spokenLanguage: 'en-US',
        inputMode: 'text',
      },
      client,
    );

    expect(saved.encryption_version).toBe(0);
    expect(db.diary_entries).toHaveLength(1);
    expect(db.diary_entries[0].encryption_version).toBe(0);
    expect(db.diary_entries[0].title).toBe('Standard Unencrypted Title');
    expect(db.diary_entries[0].content).toBe('Unconfigured user note');
    expect(db.diary_entries[0].ciphertext).toBeNull();
  });

  it('2. allows configured E2EE users with valid unlocked keys to create only v1 encrypted entries', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);
    db.authenticatedUserId = userE2ee;
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);

    const saved = await saveDiaryEntry(
      {
        userId: userE2ee,
        title: 'Secret Headline',
        content: 'Strictly encrypted content',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      db.asClient(),
    );

    expect(saved.encryption_version).toBe(1);
    expect(saved.title).toBe('Secret Headline');
    expect(db.diary_entries).toHaveLength(1);
    expect(db.diary_entries[0].encryption_version).toBe(1);
    expect(db.diary_entries[0].title).toBeNull();
    expect(db.diary_entries[0].content).toBeNull();
    expect(typeof db.diary_entries[0].ciphertext).toBe('string');
    expect(typeof db.diary_entries[0].iv).toBe('string');
  });

  it('3. rejects configured E2EE user with null/missing sessionKeys without writing plaintext', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);

    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          title: 'Should Fail',
          content: 'Must never become v0',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: null },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/Diary is locked/);

    expect(db.diary_entries).toHaveLength(0);
  });

  it('4. prevents locked E2EE users from saving new entries even when e2eeEnabled: false is supplied', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);

    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          title: 'Downgrade Attempt',
          content: 'Must not fall back to v0',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: false, sessionKeys: null },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/End-to-end encryption is configured/);

    expect(db.diary_entries).toHaveLength(0);
  });

  it('5. rejects cleared, wrong-user, wrong-epoch, incomplete-setup, and mismatched-auth writes', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 2);
    const keysCleared = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 2);
    keysCleared.clear();

    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          content: 'Cleared keys write',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: keysCleared },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/Diary is locked/);

    const wrongUserKeys = await createDmkSessionKeys(generateDiaryMasterKey(), userOther, 2);
    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          content: 'Wrong user keys',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: wrongUserKeys },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/does not match/);

    const staleEpochKeys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);
    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          content: 'Stale epoch keys',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: staleEpochKeys },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/does not match unlocked session epoch/);

    const validKeys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 2);
    db.authenticatedUserId = userOther;
    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          content: 'Auth mismatch',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: validKeys },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/Authenticated session does not match/);

    // Incomplete setup rejects writes fail-closed
    db.authenticatedUserId = null;
    db.seedIncompleteUser(userOther);
    await expect(
      saveDiaryEntry(
        {
          userId: userOther,
          content: 'Incomplete user',
          spokenLanguage: 'en-US',
          inputMode: 'text',
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/setup is incomplete/);

    expect(db.diary_entries).toHaveLength(0);
  });

  it('6. never falls back to plaintext when an encrypted write fails', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);
    db.failNextInsertTable = 'diary_entries';

    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          title: 'Private Note',
          content: 'Must reject on DB failure without plaintext retry',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: keys },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/Simulated insert error/);

    expect(db.diary_entries).toHaveLength(0);
  });

  it('7-9. E2EE user editing a legacy v0 entry sees explicit warning, Cancel leaves entry unchanged, and saving requires explicit confirmation', async () => {
    const { fakeDocument } = installMinimalDom();
    const db = new FakeDbHarness();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);

    // Seed an unconfigured legacy v0 entry BEFORE opt-in
    const seededV0 = await saveDiaryEntry(
      {
        userId: userE2ee,
        title: 'Legacy Title Before Opt-In',
        content: 'Original legacy v0 plaintext body',
        spokenLanguage: 'en-US',
        inputMode: 'text',
      },
      db.asClient(),
    );
    expect(seededV0.encryption_version).toBe(0);

    // Now user enables E2EE
    db.seedE2eeUser(userE2ee, 1);

    // Direct v0 update WITHOUT explicit confirmation fails closed
    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          entryId: seededV0.id,
          title: 'Overwritten Silently?',
          content: 'Attempted silent edit',
          spokenLanguage: 'en-US',
          inputMode: 'text',
          e2ee: { e2eeEnabled: true, sessionKeys: keys },
        },
        db.asClient(),
      ),
    ).rejects.toThrow(/legacy plaintext \(v0\)/);
    expect(db.diary_entries[0].content).toBe('Original legacy v0 plaintext body');

    // Render DiaryEntryPage UI with E2EE unlocked and legacy v0 entry
    authState.user = { id: userE2ee };
    authState.configured = true;
    authState.isDevPreview = false;
    lockState.status = 'unlocked';
    lockState.sessionKeys = keys;
    paramsState.id = seededV0.id;

    fetchEntryByIdMock.mockImplementation((id, uid, e2eeCtx) =>
      vi
        .importActual<typeof import('../../src/lib/diaryService.ts')>('../../src/lib/diaryService.ts')
        .then((m) => m.fetchDiaryEntryById(id, uid, e2eeCtx, db.asClient())),
    );
    resolveDiaryMediaUiMock.mockResolvedValue({ photos: [], audio: null });
    saveDiaryEntryUiMock.mockImplementation((input) =>
      vi
        .importActual<typeof import('../../src/lib/diaryService.ts')>('../../src/lib/diaryService.ts')
        .then((m) => m.saveDiaryEntry(input, db.asClient())),
    );

    const container = new FakeElement('div', fakeDocument);
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(React.createElement(DiaryEntryPage));
    });
    for (let i = 0; i < 15; i += 1) {
      if (walkElements(container, (el) => el.getAttribute('data-testid') === 'legacy-v0-notice').length > 0) {
        break;
      }
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }

    // Read view clearly identifies legacy v0 plaintext & links to /profile migration workflow
    const readBanner = walkElements(
      container,
      (el) => el.getAttribute('data-testid') === 'legacy-v0-notice',
    )[0];
    expect(readBanner).toBeDefined();
    expect(collectText(readBanner)).toContain('legacy plaintext (v0)');
    expect(
      walkElements(readBanner, (el) => el.tagName === 'A' && el.getAttribute('href') === '/profile'),
    ).toHaveLength(1);

    // Click Edit -> warning + checkbox appear
    const editBtn = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && collectText(el).trim() === 'Edit',
    )[0];
    expect(editBtn).toBeDefined();
    await act(async () => {
      (getReactProps(editBtn).onClick as () => void)();
    });

    const editWarning = walkElements(
      container,
      (el) => el.getAttribute('data-testid') === 'legacy-v0-edit-warning',
    )[0];
    expect(editWarning).toBeDefined();
    expect(collectText(editWarning)).toContain('never silently migrates');

    // Submitting WITHOUT checking acknowledgment blocks saveDiaryEntry completely
    const form = walkElements(container, (el) => el.tagName === 'FORM')[0];
    await act(async () => {
      await (getReactProps(form).onSubmit as (e: { preventDefault(): void }) => Promise<void>)({
        preventDefault() {},
      });
    });
    expect(saveDiaryEntryUiMock).not.toHaveBeenCalled();

    // Test #8: Click Cancel -> original entry remains untouched in DB and reading view returns
    const cancelBtn = walkElements(
      form,
      (el) => el.tagName === 'BUTTON' && collectText(el).trim() === 'Cancel',
    )[0];
    await act(async () => {
      (getReactProps(cancelBtn).onClick as () => void)();
    });
    expect(db.diary_entries[0].content).toBe('Original legacy v0 plaintext body');
    expect(db.diary_entries[0].encryption_version).toBe(0);
    expect(saveDiaryEntryUiMock).not.toHaveBeenCalled();

    // Test #9: Re-enter Edit, acknowledge warning checkbox, submit -> explicitly updates v0 in-place cleanly without silent conversion to v1
    const editBtn2 = walkElements(
      container,
      (el) => el.tagName === 'BUTTON' && collectText(el).trim() === 'Edit',
    )[0];
    await act(async () => {
      (getReactProps(editBtn2).onClick as () => void)();
    });

    const textarea = walkElements(container, (el) => el.tagName === 'TEXTAREA')[0];
    await act(async () => {
      (getReactProps(textarea).onChange as (e: { target: { value: string } }) => void)({
        target: { value: 'Updated legacy text with explicit user consent' },
      });
    });

    const ackCheckbox = walkElements(
      container,
      (el) =>
        el.tagName === 'INPUT' &&
        (el.type === 'checkbox' || el.getAttribute('type') === 'checkbox'),
    )[0];
    await act(async () => {
      (getReactProps(ackCheckbox).onChange as (e: { target: { checked: boolean } }) => void)({
        target: { checked: true },
      });
    });

    const form2 = walkElements(container, (el) => el.tagName === 'FORM')[0];
    await act(async () => {
      await (getReactProps(form2).onSubmit as (e: { preventDefault(): void }) => Promise<void>)({
        preventDefault() {},
      });
    });

    expect(saveDiaryEntryUiMock).toHaveBeenCalledTimes(1);
    expect(saveDiaryEntryUiMock.mock.calls[0][0]).toMatchObject({
      entryId: seededV0.id,
      confirmLegacyPlaintextEdit: true,
    });
    expect(db.diary_entries[0].encryption_version).toBe(0);
    expect(db.diary_entries[0].content).toBe('Updated legacy text with explicit user consent');
    expect(db.diary_entries[0].ciphertext).toBeNull();
  });

  it('10-11. existing v1 entries continue to update as v1 encrypted, and explicit legacy migration upgrades v0 -> v1', async () => {
    const db = new FakeDbHarness();
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);

    // Seed legacy entry first, then enable E2EE
    const legacy = await saveDiaryEntry(
      {
        userId: userE2ee,
        title: 'Pre-Opt-In Page',
        content: 'Will be explicitly migrated',
        spokenLanguage: 'en-US',
        inputMode: 'text',
      },
      db.asClient(),
    );
    db.seedE2eeUser(userE2ee, 1);

    // Also create a v1 encrypted entry and update it
    const v1 = await saveDiaryEntry(
      {
        userId: userE2ee,
        title: 'Encrypted V1',
        content: 'Initial v1 body',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      db.asClient(),
    );
    const updatedV1 = await saveDiaryEntry(
      {
        userId: userE2ee,
        entryId: v1.id,
        title: 'Encrypted V1 Updated',
        content: 'Updated v1 body',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      db.asClient(),
    );
    expect(updatedV1.encryption_version).toBe(1);
    const rawUpdatedV1 = db.diary_entries.find((e) => e.id === v1.id)!;
    expect(rawUpdatedV1.encryption_version).toBe(1);
    expect(rawUpdatedV1.title).toBeNull();
    expect(rawUpdatedV1.content).toBeNull();
    expect(typeof rawUpdatedV1.ciphertext).toBe('string');

    // Explicit legacy migration of legacy entry succeeds cleanly
    const mig = await migrateSingleLegacyEntry({
      userId: userE2ee,
      entryId: legacy.id,
      sessionKeys: keys,
      clientOverride: db.asClient(),
    });
    expect(mig.status).toBe('migrated');
    const rawMigrated = db.diary_entries.find((e) => e.id === legacy.id)!;
    expect(rawMigrated.encryption_version).toBe(1);
    expect(rawMigrated.content).toBeNull();
    expect(typeof rawMigrated.ciphertext).toBe('string');
  });

  it('12. preserves Dev Preview saves and Community publicThoughts plaintext behavior', async () => {
    installMinimalDom();
    setDevPreviewActive(true);
    const previewSaved = await saveDiaryEntry({
      userId: DEV_PREVIEW_USER_ID,
      title: 'Dev Preview Note',
      content: 'Local preview diary entry',
      spokenLanguage: 'en-US',
      inputMode: 'text',
    });
    expect(previewSaved.user_id).toBe(DEV_PREVIEW_USER_ID);
    expect(previewSaved.content).toBe('Local preview diary entry');

    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);
    await publishThought(
      {
        userId: userE2ee,
        content: 'Public reflection shared intentionally.',
        category: 'Gratitude',
        visibility: 'anonymous',
        language: 'en-US',
        sourceEntryId: null,
      },
      db.asClient(),
    );
    expect(db.public_thoughts).toHaveLength(1);
    expect(db.public_thoughts[0].content).toBe('Public reflection shared intentionally.');
  });

  it('13. direct service calls cannot bypass enforcement by omitting e2ee context or when key lookup errors', async () => {
    const db = new FakeDbHarness();
    db.seedE2eeUser(userE2ee, 1);
    const client = db.asClient();

    // Omitting e2ee completely on saveDiaryEntry fails closed
    await expect(
      saveDiaryEntry(
        {
          userId: userE2ee,
          title: 'Bypass Attempt',
          content: 'Omitted e2ee argument',
          spokenLanguage: 'en-US',
          inputMode: 'text',
        },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    // Direct calls to toggleDiaryFavorite, toggleDiaryPinned, upsertEntryTranslation without e2ee fail closed
    const fakeKeys = await createDmkSessionKeys(generateDiaryMasterKey(), userE2ee, 1);
    const created = await saveDiaryEntry(
      {
        userId: userE2ee,
        content: 'Protected entry',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        e2ee: { e2eeEnabled: true, sessionKeys: fakeKeys },
      },
      client,
    );

    await expect(
      toggleDiaryFavorite(created.id, userE2ee, true, undefined, client),
    ).rejects.toThrow(/Diary is locked/);
    await expect(
      toggleDiaryPinned(created.id, userE2ee, true, undefined, client),
    ).rejects.toThrow(/Diary is locked/);
    await expect(
      upsertEntryTranslation(
        {
          entryId: created.id,
          userId: userE2ee,
          sourceLanguage: 'en-US',
          targetLanguage: 'hi',
          sourceContentHash: 'h',
          translatedText: 'Bypass',
          provider: 'groq-translate',
        },
        client,
      ),
    ).rejects.toThrow(/Diary is locked/);

    // Simulated DB/network error reading user_encryption_keys fails closed (never falls back to unconfigured)
    db.failKeyLookup = true;
    await expect(
      saveDiaryEntry(
        {
          userId: userPlain,
          content: 'Should reject when key status unknown',
          spokenLanguage: 'en-US',
          inputMode: 'text',
        },
        client,
      ),
    ).rejects.toThrow(/Unable to read diary encryption key state/);

    expect(db.diary_entries).toHaveLength(1);
  });
});
