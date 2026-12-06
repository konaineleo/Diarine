import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDmkSessionKeys,
  generateDiaryMasterKey,
  type DmkSessionKeys,
} from '../../src/crypto/index.ts';
import {
  _getPendingEntryMutationQueueCountForTest,
  fetchDiaryEntryById,
  saveDiaryEntry,
  toggleDiaryFavorite,
  toggleDiaryPinned,
} from '../../src/lib/diaryService.ts';
import {
  useEntryToggleController,
} from '../../src/hooks/useEntryToggleController.ts';
import type { DiaryEntry } from '../../src/types/database.ts';

type RowRecord = Record<string, unknown>;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class Phase55MockSupabase {
  diary_entries: RowRecord[] = [];
  tags: RowRecord[] = [];
  entry_tags: RowRecord[] = [];
  entry_translations: RowRecord[] = [];
  voice_recordings: RowRecord[] = [];
  user_encryption_keys: RowRecord[] = [];
  user_encryption_key_history: RowRecord[] = [];
  moods: RowRecord[] = [];

  /** Optional per-entry delay hooks to simulate overlapping / paused DB operations. */
  onUpdateHook: ((entryId: string, callSeq: number) => Promise<void>) | null = null;
  onSelectEntryHook: ((entryId: string, callSeq: number) => Promise<void>) | null = null;
  failNextUpdateEntryId: string | null = null;
  updateCallSeq = 0;
  selectCallSeq = 0;

  seedE2eeUser(userId: string, dmkEpoch = 1) {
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

  private clone<T>(v: T): T {
    return structuredClone(v);
  }

  private hydrateEntry(row: RowRecord): RowRecord {
    const out = this.clone(row);
    out.mood = null;
    out.entry_tags = [];
    return out;
  }

  asClient() {
    return buildMockClient(this);
  }

  readEntryRaw(entryId: string): RowRecord {
    const row = this.diary_entries.find((e) => e.id === entryId);
    if (!row) throw new Error(`Entry ${entryId} missing`);
    return this.clone(row);
  }

  async performSelect(table: string, filters: Array<(r: RowRecord) => boolean>, wantSingle: 'none' | 'maybe' | 'single') {
    const tableArr = this.getTable(table);
    const matched = tableArr.filter((r) => filters.every((fn) => fn(r)));
    if (table === 'diary_entries' && matched[0]?.id && this.onSelectEntryHook) {
      this.selectCallSeq += 1;
      await this.onSelectEntryHook(String(matched[0].id), this.selectCallSeq);
    }
    const hydrated = matched.map((r) =>
      table === 'diary_entries' ? this.hydrateEntry(r) : this.clone(r),
    );
    if (wantSingle === 'maybe') return { data: hydrated[0] ?? null, error: null };
    if (wantSingle === 'single') {
      return hydrated[0]
        ? { data: hydrated[0], error: null }
        : { data: null, error: new Error('Row not found') };
    }
    return { data: hydrated, error: null };
  }

  async performInsert(table: string, payload: unknown, wantSingle: 'none' | 'maybe' | 'single') {
    const tableArr = this.getTable(table);
    const nowIso = new Date().toISOString();
    const items = (Array.isArray(payload) ? payload : [payload]) as RowRecord[];
    const inserted: RowRecord[] = [];
    for (const raw of items) {
      const row: RowRecord = {
        id: raw.id ?? crypto.randomUUID(),
        created_at: raw.created_at ?? nowIso,
        updated_at: raw.updated_at ?? nowIso,
        ...(table === 'diary_entries'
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
        ...this.clone(raw),
      };
      tableArr.push(row);
      inserted.push(this.clone(row));
    }
    if (wantSingle === 'single') return { data: inserted[0], error: null };
    return { data: inserted, error: null };
  }

  async performUpdate(table: string, filters: Array<(r: RowRecord) => boolean>, payload: unknown) {
    const tableArr = this.getTable(table);
    const matched = tableArr.filter((r) => filters.every((fn) => fn(r)));
    if (table === 'diary_entries' && matched[0]?.id) {
      const entryId = String(matched[0].id);
      this.updateCallSeq += 1;
      if (this.onUpdateHook) {
        await this.onUpdateHook(entryId, this.updateCallSeq);
      }
      if (this.failNextUpdateEntryId === entryId) {
        this.failNextUpdateEntryId = null;
        return { data: null, error: new Error(`Simulated update failure on ${entryId}`) };
      }
    }
    const patch = this.clone(payload as RowRecord);
    const nowIso = new Date().toISOString();
    for (const row of matched) {
      Object.assign(row, patch, { updated_at: nowIso });
    }
    return { data: null, error: null };
  }

  private getTable(name: string): RowRecord[] {
    switch (name) {
      case 'diary_entries':
        return this.diary_entries;
      case 'tags':
        return this.tags;
      case 'entry_tags':
        return this.entry_tags;
      case 'entry_translations':
        return this.entry_translations;
      case 'voice_recordings':
        return this.voice_recordings;
      case 'user_encryption_keys':
        return this.user_encryption_keys;
      case 'user_encryption_key_history':
        return this.user_encryption_key_history;
      case 'moods':
        return this.moods;
      default:
        throw new Error(`Unsupported table ${name}`);
    }
  }
}

function buildMockClient(db: Phase55MockSupabase) {
  const from = (tableName: string) => {
    const filters: Array<(r: RowRecord) => boolean> = [];
    let mode: 'select' | 'insert' | 'update' = 'select';
    let payload: unknown = null;
    let wantSingle: 'none' | 'maybe' | 'single' = 'none';

    const execute = async () => {
      if (mode === 'insert') return await db.performInsert(tableName, payload, wantSingle);
      if (mode === 'update') return await db.performUpdate(tableName, filters, payload);
      return await db.performSelect(tableName, filters, wantSingle);
    };

    const builder = {
      select() {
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
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return execute().then(onfulfilled, onrejected);
      },
    };
    return builder;
  };

  return {
    from,
    storage: {
      from: () => ({
        upload: async () => ({ error: null }),
        download: async () => ({ data: null, error: new Error('none') }),
        remove: async () => ({ error: null }),
        createSignedUrl: async () => ({ data: { signedUrl: '' }, error: null }),
      }),
    },
  } as unknown as Parameters<typeof saveDiaryEntry>[1];
}

class FakeElement {
  nodeType = 1;
  tagName: string;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  style: Record<string, string> = {};
  ownerDocument: unknown;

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
    if (!refNode) this.children.push(newNode);
    else {
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
    }
    return newNode;
  }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

function installMinimalDom() {
  class FakeHTMLIFrameElement {}
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeDocument: Record<string, unknown> = {
    nodeType: 9,
    defaultView: fakeWindow,
    createElement: (tag: string) => new FakeElement(tag, fakeDocument),
    createTextNode: (text: string) => ({ nodeType: 3, nodeValue: text, data: text }),
    createComment: (text: string) => ({ nodeType: 8, nodeValue: text, data: text }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  fakeWindow.document = fakeDocument;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  return { fakeDocument };
}

describe('Phase 5.5 — MEDIUM-3: Favorite & Pin Concurrency & Race Fix', () => {
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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
  });

  afterEach(async () => {
    for (const root of rootsToUnmount) {
      await act(async () => {
        root.unmount();
      });
    }
    for (let i = savedDescriptors.length - 1; i >= 0; i -= 1) {
      const [target, key, desc] = savedDescriptors[i];
      if (desc) Object.defineProperty(target, key, desc);
      else delete (target as Record<PropertyKey, unknown>)[key];
    }
    vi.restoreAllMocks();
  });

  async function seedE2eeEntry(
    db: Phase55MockSupabase,
    keys: DmkSessionKeys,
    initial?: { isFavorite?: boolean; isPinned?: boolean },
  ) {
    return await saveDiaryEntry(
      {
        userId: userA,
        title: 'Concurrency Entry',
        content: 'Testing rapid toggles',
        spokenLanguage: 'en-US',
        inputMode: 'text',
        isFavorite: initial?.isFavorite ?? false,
        isPinned: initial?.isPinned ?? false,
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
      },
      db.asClient(),
    );
  }

  it('1. executes rapid repeated favorite toggles in strict FIFO order for E2EE entries', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry = await seedE2eeEntry(db, keys);

    // Track concurrent updates to verify zero parallel overlap for the same entry
    let activeUpdates = 0;
    let maxConcurrent = 0;
    const committedSequence: number[] = [];
    db.onUpdateHook = async (_id, callSeq) => {
      activeUpdates += 1;
      maxConcurrent = Math.max(maxConcurrent, activeUpdates);
      await new Promise((r) => setTimeout(r, 8));
      committedSequence.push(callSeq);
      activeUpdates -= 1;
    };

    const results = await Promise.all([
      toggleDiaryFavorite(entry.id, userA, true, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryFavorite(entry.id, userA, false, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryFavorite(entry.id, userA, true, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryFavorite(entry.id, userA, false, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryFavorite(entry.id, userA, true, { e2eeEnabled: true, sessionKeys: keys }, client),
    ]);

    expect(maxConcurrent).toBe(1);
    expect(committedSequence).toEqual([1, 2, 3, 4, 5]);
    expect(results.map((r) => r.is_favorite)).toEqual([true, false, true, false, true]);

    const reloaded = await fetchDiaryEntryById(
      entry.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    expect(reloaded?.is_favorite).toBe(true);
    expect(reloaded?.is_pinned).toBe(false);
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('2. executes rapid repeated pin toggles in strict FIFO order without lost updates', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry = await seedE2eeEntry(db, keys);

    const results = await Promise.all([
      toggleDiaryPinned(entry.id, userA, true, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryPinned(entry.id, userA, false, { e2eeEnabled: true, sessionKeys: keys }, client),
      toggleDiaryPinned(entry.id, userA, true, { e2eeEnabled: true, sessionKeys: keys }, client),
    ]);

    expect(results.map((r) => r.is_pinned)).toEqual([true, false, true]);
    const reloaded = await fetchDiaryEntryById(
      entry.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    expect(reloaded?.is_pinned).toBe(true);
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('3. prevents overlapping favorite, pin, and edit updates on the same E2EE entry from clobbering each other', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry = await seedE2eeEntry(db, keys, { isFavorite: false, isPinned: false });

    const firstUpdatePaused = createDeferred<void>();
    const releaseFirstUpdate = createDeferred<void>();
    db.onUpdateHook = async (_id, callSeq) => {
      if (callSeq === 1) {
        firstUpdatePaused.resolve();
        await releaseFirstUpdate.promise;
      }
    };

    const pFav = toggleDiaryFavorite(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    await firstUpdatePaused.promise;

    // While fav update is mid-flight, start pin update AND verify it queues cleanly rather than reading stale ciphertext
    const pPin = toggleDiaryPinned(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );

    releaseFirstUpdate.resolve();
    const [resFav, resPin] = await Promise.all([pFav, pPin]);

    expect(resFav).toEqual({ is_favorite: true, is_pinned: false });
    expect(resPin).toEqual({ is_favorite: true, is_pinned: true });

    const reloaded = await fetchDiaryEntryById(
      entry.id,
      userA,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    expect(reloaded?.is_favorite).toBe(true);
    expect(reloaded?.is_pinned).toBe(true);
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('4. allows updates on different entries to complete independently without cross-entry blocking', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry1 = await seedE2eeEntry(db, keys);
    const entry2 = await seedE2eeEntry(db, keys);

    const entry1UpdateStarted = createDeferred<void>();
    const releaseEntry1 = createDeferred<void>();
    db.onUpdateHook = async (id) => {
      if (id === entry1.id) {
        entry1UpdateStarted.resolve();
        await releaseEntry1.promise;
      }
    };

    const p1 = toggleDiaryFavorite(
      entry1.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    await entry1UpdateStarted.promise;

    let entry2Finished = false;
    const p2 = toggleDiaryPinned(
      entry2.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    ).then((res) => {
      entry2Finished = true;
      return res;
    });

    await p2;
    expect(entry2Finished).toBe(true);
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(1);

    releaseEntry1.resolve();
    await p1;
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('5. recovers cleanly when an earlier queued request rejects, executing subsequent toggles and cleaning up queues', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry = await seedE2eeEntry(db, keys, { isFavorite: false, isPinned: false });

    const pauseFirst = createDeferred<void>();
    const releaseFirst = createDeferred<void>();
    db.onUpdateHook = async (_id, seq) => {
      if (seq === 1) {
        pauseFirst.resolve();
        await releaseFirst.promise;
      }
    };
    db.failNextUpdateEntryId = entry.id;

    const pFail = toggleDiaryFavorite(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    await pauseFirst.promise;

    // Enqueue second toggle synchronously while first is about to fail
    const pRecover = toggleDiaryPinned(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(1);

    releaseFirst.resolve();
    await expect(pFail).rejects.toThrow(/Simulated update failure/);

    // Subsequent toggle still executes and succeeds cleanly
    const recoverRes = await pRecover;
    expect(recoverRes).toEqual({ is_favorite: false, is_pinned: true });
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('6. UI toggle controller handles rapid double clicks, out-of-order responses, cross-field updates, and rollbacks safely', async () => {
    const { fakeDocument } = installMinimalDom();

    let hookApi!: ReturnType<typeof useEntryToggleController>;
    let entryState: DiaryEntry = {
      id: 'entry-ui-race',
      user_id: userA,
      title: 'UI Test',
      content: 'Body',
      spoken_language: 'en-US',
      input_mode: 'text',
      mood_id: null,
      entry_date: '2026-12-06T12:00:00.000Z',
      audio_path: null,
      audio_duration_seconds: null,
      photo_paths: [],
      is_favorite: false,
      is_pinned: false,
      encryption_version: 1,
      dmk_epoch: 1,
      created_at: '2026-12-06T12:00:00.000Z',
      updated_at: '2026-12-06T12:00:00.000Z',
    };

    const applyField = (entryId: string, field: 'is_favorite' | 'is_pinned', val: boolean) => {
      if (entryState.id === entryId) {
        entryState = { ...entryState, [field]: val };
      }
    };

    function Harness() {
      hookApi = useEntryToggleController();
      return null;
    }

    const container = new FakeElement('div', fakeDocument);
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(React.createElement(Harness));
    });

    // (a) Same-tick rapid double-click (out-of-order response resolution):
    // Click 1 wants true (slow p1), Click 2 wants false (fast p2 finishes first)
    const p1 = createDeferred<{ is_favorite: boolean; is_pinned: boolean }>();
    const p2 = createDeferred<{ is_favorite: boolean; is_pinned: boolean }>();
    const sentValues: boolean[] = [];

    let out1!: Promise<unknown>;
    let out2!: Promise<unknown>;
    await act(async () => {
      out1 = hookApi.executeToggle({
        entry: entryState,
        field: 'is_favorite',
        applyFieldState: applyField,
        persist: (_id, next) => {
          sentValues.push(next);
          return p1.promise;
        },
      });
      // Immediately second click before React re-renders: must compute `!true = false`!
      out2 = hookApi.executeToggle({
        entry: entryState,
        field: 'is_favorite',
        applyFieldState: applyField,
        persist: (_id, next) => {
          sentValues.push(next);
          return p2.promise;
        },
      });
    });

    expect(sentValues).toEqual([true, false]);
    expect(entryState.is_favorite).toBe(false);

    // Concurrent pin toggle while favorite toggle is pending does not get overwritten
    const pPin = createDeferred<{ is_favorite: boolean; is_pinned: boolean }>();
    let outPin!: Promise<unknown>;
    await act(async () => {
      outPin = hookApi.executeToggle({
        entry: entryState,
        field: 'is_pinned',
        applyFieldState: applyField,
        persist: () => pPin.promise,
      });
    });
    expect(entryState.is_pinned).toBe(true);

    // p2 settles FIRST -> commits false
    await act(async () => {
      p2.resolve({ is_favorite: false, is_pinned: true });
      await out2;
    });
    expect(entryState.is_favorite).toBe(false);

    // Now stale p1 settles LATE with true -> must be ignored as superseded!
    await act(async () => {
      p1.resolve({ is_favorite: true, is_pinned: false });
      const res1 = await out1;
      expect(res1).toMatchObject({ status: 'superseded' });
    });
    expect(entryState.is_favorite).toBe(false);

    await act(async () => {
      pPin.resolve({ is_favorite: false, is_pinned: true });
      await outPin;
    });
    expect(entryState.is_favorite).toBe(false);
    expect(entryState.is_pinned).toBe(true);

    // (b) Failure rollback preserves the other field (`is_pinned: true`) and rolls back ONLY `is_favorite`
    const pFail = createDeferred<{ is_favorite: boolean; is_pinned: boolean }>();
    let outFail!: Promise<unknown>;
    await act(async () => {
      outFail = hookApi.executeToggle({
        entry: entryState,
        field: 'is_favorite',
        applyFieldState: applyField,
        persist: () => pFail.promise,
      });
    });
    expect(entryState.is_favorite).toBe(true);
    expect(entryState.is_pinned).toBe(true);

    await act(async () => {
      pFail.reject(new Error('Network down'));
      const failRes = await outFail;
      expect(failRes).toMatchObject({ status: 'rolled_back', nextValue: false });
    });
    expect(entryState.is_favorite).toBe(false);
    expect(entryState.is_pinned).toBe(true);

    // (c) Unmount during pending request prevents post-unmount state updates
    const pUnmount = createDeferred<{ is_favorite: boolean; is_pinned: boolean }>();
    let outUnmount!: Promise<unknown>;
    await act(async () => {
      outUnmount = hookApi.executeToggle({
        entry: entryState,
        field: 'is_favorite',
        applyFieldState: applyField,
        persist: () => pUnmount.promise,
      });
    });
    await act(async () => {
      root.unmount();
    });
    const entryBeforeLateSettle = entryState;
    pUnmount.resolve({ is_favorite: false, is_pinned: false });
    const unmountOutcome = await outUnmount;
    expect(unmountOutcome).toMatchObject({ status: 'unmounted' });
    expect(entryState).toBe(entryBeforeLateSettle);
  });

  it('7. works consistently for non-E2EE v0 entries and preserves E2EE fail-closed enforcement on locked accounts', async () => {
    const db = new Phase55MockSupabase();
    const client = db.asClient();
    const userLegacy = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const v0Entry = await saveDiaryEntry(
      {
        userId: userLegacy,
        title: 'Legacy Entry',
        content: 'Unencrypted body',
        spokenLanguage: 'en-US',
        inputMode: 'text',
      },
      client,
    );

    const [v0Fav, v0Pin] = await Promise.all([
      toggleDiaryFavorite(v0Entry.id, userLegacy, true, undefined, client),
      toggleDiaryPinned(v0Entry.id, userLegacy, true, undefined, client),
    ]);
    expect(v0Fav).toEqual({ is_favorite: true, is_pinned: false });
    expect(v0Pin).toEqual({ is_favorite: true, is_pinned: true });
    expect(db.readEntryRaw(v0Entry.id).encryption_version).toBe(0);

    // Configured E2EE account cannot toggle when locked or sessionKeys omitted (no plaintext fallback)
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const v1Entry = await seedE2eeEntry(db, keys);

    await expect(
      toggleDiaryFavorite(v1Entry.id, userA, true, { e2eeEnabled: true, sessionKeys: null }, client),
    ).rejects.toThrow(/Diary is locked/);

    await expect(
      toggleDiaryPinned(v1Entry.id, userA, true, undefined, client),
    ).rejects.toThrow(/Diary is locked/);

    const rawAfterLock = db.readEntryRaw(v1Entry.id);
    expect(rawAfterLock.encryption_version).toBe(1);
    expect(rawAfterLock.content).toBeNull();
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });

  it('8. protects queue cleanup against race where op #1 finishing cannot remove op #2 queue tail', async () => {
    const db = new Phase55MockSupabase();
    db.seedE2eeUser(userA, 1);
    const keys = await createDmkSessionKeys(generateDiaryMasterKey(), userA, 1);
    const client = db.asClient();
    const entry = await seedE2eeEntry(db, keys);

    const releaseOp1 = createDeferred<void>();
    const releaseOp2 = createDeferred<void>();
    const op2Started = createDeferred<void>();
    db.onUpdateHook = async (_id, seq) => {
      if (seq === 1) await releaseOp1.promise;
      if (seq === 2) {
        op2Started.resolve();
        await releaseOp2.promise;
      }
    };

    const op1 = toggleDiaryFavorite(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );
    const op2 = toggleDiaryPinned(
      entry.id,
      userA,
      true,
      { e2eeEnabled: true, sessionKeys: keys },
      client,
    );

    releaseOp1.resolve();
    await op1;
    await op2Started.promise;

    // Op #1 finished & ran its finally block, yet op #2's queue entry MUST still be active!
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(1);

    releaseOp2.resolve();
    await op2;
    expect(_getPendingEntryMutationQueueCountForTest()).toBe(0);
  });
});
