import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDmkSessionKeys,
  generateDiaryMasterKey,
  utf8ToBytes,
  type DmkSessionKeys,
} from '../../src/crypto/index.ts';
import { encryptMediaBlob } from '../../src/lib/diaryCrypto.ts';
import type { DiaryEntry } from '../../src/types/database.ts';
import type { DiaryLockStatus } from '../../src/contexts/useDiaryLock.ts';

const {
  authState,
  lockState,
  toastFn,
  navigateFn,
  paramsState,
  fetchEntryByIdMock,
  fetchMoodsMock,
  resolveDiaryMediaMock,
  deleteDiaryEntryMock,
} = vi.hoisted(() => ({
  authState: {
    user: { id: 'user-page-1' } as { id: string } | null,
    configured: true,
    isDevPreview: false,
  },
  lockState: {
    status: 'unlocked' as DiaryLockStatus,
    sessionKeys: null as DmkSessionKeys | null,
  },
  toastFn: vi.fn(),
  navigateFn: vi.fn(),
  paramsState: { id: 'entry-ui-1' },
  fetchEntryByIdMock: vi.fn(),
  fetchMoodsMock: vi.fn(),
  resolveDiaryMediaMock: vi.fn(),
  deleteDiaryEntryMock: vi.fn(),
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
    fetchDiaryEntryById: (...args: unknown[]) =>
      fetchEntryByIdMock.mock.calls.length > 0 || fetchEntryByIdMock.getMockImplementation()
        ? fetchEntryByIdMock(...args)
        : actual.fetchDiaryEntryById(...(args as Parameters<typeof actual.fetchDiaryEntryById>)),
    fetchMoods: (...args: unknown[]) =>
      fetchMoodsMock.getMockImplementation()
        ? fetchMoodsMock(...args)
        : Promise.resolve([]),
    resolveDiaryEntryMedia: (...args: Parameters<typeof actual.resolveDiaryEntryMedia>) =>
      resolveDiaryMediaMock.getMockImplementation()
        ? resolveDiaryMediaMock(...args)
        : actual.resolveDiaryEntryMedia(...args),
    deleteDiaryEntry: (...args: Parameters<typeof actual.deleteDiaryEntry>) =>
      deleteDiaryEntryMock.getMockImplementation()
        ? deleteDiaryEntryMock(...args)
        : actual.deleteDiaryEntry(...args),
  };
});

import {
  downloadAndDecryptDiaryMedia,
  resolveDiaryEntryMedia,
} from '../../src/lib/diaryService.ts';
import {
  useDiaryEntryMedia,
  type UseDiaryEntryMediaOptions,
} from '../../src/hooks/useDiaryEntryMedia.ts';
import { DiaryEntryPage } from '../../src/pages/DiaryEntryPage.tsx';

class FakeElement {
  nodeType = 1;
  tagName: string;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  ownerDocument: unknown;
  textContent = '';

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
    if (idx === -1) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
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

  hasAttribute(name: string) {
    return this.attrs.has(name);
  }

  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() {
    return true;
  }
}

function walkElements(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const results: FakeElement[] = [];
  const visit = (node: FakeElement) => {
    if (node.nodeType === 1 && predicate(node)) {
      results.push(node);
    }
    for (const child of node.children ?? []) {
      visit(child);
    }
  };
  visit(root);
  return results;
}

function getReactProps(el: FakeElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

function installMinimalDomGlobals() {
  class FakeHTMLIFrameElement {}
  const fakeWindow: Record<string, unknown> = {
    HTMLIFrameElement: FakeHTMLIFrameElement,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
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
  const body = new FakeElement('body', fakeDocument);
  const head = new FakeElement('head', fakeDocument);
  fakeDocument.body = body;
  fakeDocument.head = head;
  fakeDocument.documentElement = body;
  fakeWindow.document = fakeDocument;

  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;

  return { fakeWindow, fakeDocument };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEncryptedEntry(overrides?: Partial<DiaryEntry>): DiaryEntry {
  const userId = 'user-1';
  const entryId = overrides?.id ?? 'entry-1';
  const photo1 = `${userId}/enc/${entryId}/photo-1.bin`;
  const photo2 = `${userId}/enc/${entryId}/photo-2.bin`;
  const audio1 = `${userId}/enc/${entryId}/audio-1.bin`;

  return {
    id: entryId,
    user_id: userId,
    title: 'Locked page',
    content: 'Secret body',
    spoken_language: 'en-US',
    input_mode: 'text',
    mood_id: null,
    entry_date: '2026-12-06T10:00:00.000Z',
    audio_path: audio1,
    audio_duration_seconds: 12,
    photo_paths: [photo1, photo2],
    is_favorite: false,
    is_pinned: false,
    encryption_version: 1,
    dmk_epoch: 1,
    media_metadata: {
      [photo1]: { kind: 'photo', mime_type: 'image/png', size_bytes: 12 },
      [photo2]: { kind: 'photo', mime_type: 'image/jpeg', size_bytes: 12 },
      [audio1]: { kind: 'audio', mime_type: 'audio/webm', size_bytes: 12 },
    },
    created_at: '2026-12-06T10:00:00.000Z',
    updated_at: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function makeMockStorageClient(
  storageMap: Map<string, Blob | Promise<Blob> | (() => Promise<Blob>)>,
) {
  return {
    storage: {
      from: (_bucket: string) => ({
        download: async (path: string) => {
          const item = storageMap.get(path);
          if (!item) {
            return { data: null, error: new Error(`Missing blob for ${path}`) };
          }
          try {
            const resolved = typeof item === 'function' ? await item() : await item;
            return { data: resolved, error: null };
          } catch (err) {
            return { data: null, error: err };
          }
        },
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://signed.example/${path}` },
          error: null,
        }),
      }),
    },
  } as unknown as Parameters<typeof resolveDiaryEntryMedia>[0]['clientOverride'];
}

describe('Phase 5.3 — MEDIUM-1: Decrypted media blob URL lifecycle', () => {
  let savedDescriptors: Array<[object, PropertyKey, PropertyDescriptor | undefined]>;
  let rootsToUnmount: Root[];
  let fakeDocument: Record<string, unknown>;
  let createdUrls: string[];
  let revokedUrls: string[];
  let activeUrlTracker: Set<string>;
  let nextBlobSeq: number;

  function saveDescriptor(target: object, key: PropertyKey) {
    savedDescriptors.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
  }

  beforeEach(() => {
    rootsToUnmount = [];
    savedDescriptors = [];
    for (const key of [
      'IS_REACT_ACT_ENVIRONMENT',
      'window',
      'document',
    ]) {
      saveDescriptor(globalThis, key);
    }
    saveDescriptor(URL, 'createObjectURL');
    saveDescriptor(URL, 'revokeObjectURL');

    const dom = installMinimalDomGlobals();
    fakeDocument = dom.fakeDocument;

    createdUrls = [];
    revokedUrls = [];
    activeUrlTracker = new Set<string>();
    nextBlobSeq = 0;

    URL.createObjectURL = vi.fn((_blob: Blob | MediaSource) => {
      nextBlobSeq += 1;
      const url = `blob:diarine-test-${nextBlobSeq}`;
      createdUrls.push(url);
      activeUrlTracker.add(url);
      return url;
    }) as typeof URL.createObjectURL;

    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
      activeUrlTracker.delete(url);
    }) as typeof URL.revokeObjectURL;

    fetchEntryByIdMock.mockReset();
    fetchMoodsMock.mockReset();
    resolveDiaryMediaMock.mockReset();
    deleteDiaryEntryMock.mockReset();
    toastFn.mockReset();
    navigateFn.mockReset();
    authState.user = { id: 'user-page-1' };
    authState.configured = true;
    authState.isDevPreview = false;
    paramsState.id = 'entry-ui-1';
  });

  afterEach(async () => {
    for (const root of rootsToUnmount) {
      await act(async () => {
        root.unmount();
      });
    }
    for (let i = savedDescriptors.length - 1; i >= 0; i -= 1) {
      const [target, key, desc] = savedDescriptors[i];
      if (desc) {
        Object.defineProperty(target, key, desc);
      } else {
        delete (target as Record<PropertyKey, unknown>)[key];
      }
    }
    vi.restoreAllMocks();
  });

  function mountMediaHook(initialProps: UseDiaryEntryMediaOptions) {
    let currentResult!: ReturnType<typeof useDiaryEntryMedia>;
    let currentProps = initialProps;
    const container = new FakeElement('div', fakeDocument);
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    function Harness({ hookProps }: { hookProps: UseDiaryEntryMediaOptions }) {
      currentResult = useDiaryEntryMedia(hookProps);
      return null;
    }

    const renderWith = async (props: UseDiaryEntryMediaOptions) => {
      currentProps = props;
      await act(async () => {
        root.render(React.createElement(Harness, { hookProps: currentProps }));
      });
    };

    return {
      renderInitial: () => renderWith(initialProps),
      rerender: (next: Partial<UseDiaryEntryMediaOptions>) =>
        renderWith({ ...currentProps, ...next }),
      unmount: async () => {
        await act(async () => {
          root.unmount();
        });
      },
      get result() {
        return currentResult;
      },
    };
  }

  async function buildEncryptedStorageFixture(
    entry: DiaryEntry,
    sessionKeys: DmkSessionKeys,
    overrides?: Map<string, Blob | Promise<Blob> | (() => Promise<Blob>)>,
  ) {
    const map = new Map<string, Blob | Promise<Blob> | (() => Promise<Blob>)>();
    for (const photoPath of entry.photo_paths) {
      if (overrides?.has(photoPath)) {
        map.set(photoPath, overrides.get(photoPath)!);
        continue;
      }
      const { encryptedBlob } = await encryptMediaBlob({
        sessionKeys,
        userId: entry.user_id,
        entryId: entry.id,
        storagePath: photoPath,
        kind: 'photo',
        blob: new Blob([utf8ToBytes(`plaintext-${photoPath}`)], { type: 'image/png' }),
        resolvedMimeType: entry.media_metadata?.[photoPath]?.mime_type ?? 'image/png',
      });
      map.set(photoPath, encryptedBlob);
    }
    if (entry.audio_path) {
      if (overrides?.has(entry.audio_path)) {
        map.set(entry.audio_path, overrides.get(entry.audio_path)!);
      } else {
        const { encryptedBlob } = await encryptMediaBlob({
          sessionKeys,
          userId: entry.user_id,
          entryId: entry.id,
          storagePath: entry.audio_path,
          kind: 'audio',
          blob: new Blob([utf8ToBytes(`plaintext-${entry.audio_path}`)], { type: 'audio/webm' }),
          resolvedMimeType: entry.media_metadata?.[entry.audio_path]?.mime_type ?? 'audio/webm',
        });
        map.set(entry.audio_path, encryptedBlob);
      }
    }
    return makeMockStorageClient(map);
  }

  it('1. successful media loading creates usable blob URLs bound to unlocked session', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();
    const client = await buildEncryptedStorageFixture(entry, keys);

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    let res!: { cancelled: boolean };
    await act(async () => {
      res = await hook.result.hydrateMedia(entry, 'user-1');
    });

    expect(res.cancelled).toBe(false);
    expect(createdUrls).toHaveLength(3);
    expect(revokedUrls).toHaveLength(0);
    expect(hook.result.signedPhotos).toHaveLength(2);
    expect(hook.result.signedAudioUrl).toBe('blob:diarine-test-3');
    expect(activeUrlTracker.size).toBe(3);
  });

  it('2. locking after URL creation revokes all owned URLs (including viewer) and clears state', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();
    const client = await buildEncryptedStorageFixture(entry, keys);

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.hydrateMedia(entry, 'user-1');
    });
    await act(async () => {
      hook.result.openPhotoViewer(entry.photo_paths[0]);
    });

    expect(createdUrls).toHaveLength(4);
    expect(hook.result.viewerPhoto?.url).toBe('blob:diarine-test-4');
    expect(activeUrlTracker.size).toBe(4);

    keys.clear();
    await hook.rerender({
      lockStatus: 'locked',
      sessionKeys: null,
      e2ee: { e2eeEnabled: true, sessionKeys: null },
    });

    expect(activeUrlTracker.size).toBe(0);
    expect(revokedUrls).toHaveLength(createdUrls.length);
    expect(new Set(revokedUrls)).toEqual(new Set(createdUrls));
    expect(hook.result.signedPhotos).toEqual([]);
    expect(hook.result.signedAudioUrl).toBeNull();
    expect(hook.result.viewerPhoto).toBeNull();
  });

  it('3. locking during download prevents further URL creation and revokes earlier partial photo URLs', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();
    const photo2Deferred = createDeferred<Blob>();
    const client = await buildEncryptedStorageFixture(
      entry,
      keys,
      new Map([[entry.photo_paths[1], photo2Deferred.promise]]),
    );

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    let hydratePromise!: Promise<{ cancelled: boolean }>;
    await act(async () => {
      hydratePromise = hook.result.hydrateMedia(entry, 'user-1');
      await Promise.resolve();
      await Promise.resolve();
    });

    // Lock before photo 2 download completes
    keys.clear();
    await hook.rerender({
      lockStatus: 'locked',
      sessionKeys: null,
      e2ee: { e2eeEnabled: true, sessionKeys: null },
    });

    const outcome = await hydratePromise;
    expect(outcome.cancelled).toBe(true);
    expect(activeUrlTracker.size).toBe(0);
    expect(hook.result.signedPhotos).toEqual([]);
    expect(hook.result.signedAudioUrl).toBeNull();

    // Now even if photo 2 download later finishes, NO new URL may be created
    const urlsBeforeLateDownload = createdUrls.length;
    const { encryptedBlob } = await encryptMediaBlob({
      sessionKeys: await createDmkSessionKeys(dmk, 'user-1', 1),
      userId: 'user-1',
      entryId: entry.id,
      storagePath: entry.photo_paths[1],
      kind: 'photo',
      blob: new Blob([utf8ToBytes('late-photo-2')], { type: 'image/jpeg' }),
      resolvedMimeType: 'image/jpeg',
    });
    await act(async () => {
      photo2Deferred.resolve(encryptedBlob);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(createdUrls.length).toBe(urlsBeforeLateDownload);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('4. locking during decryption prevents URL creation even if subtle.decrypt finishes afterward', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry({ photo_paths: ['user-1/enc/entry-1/photo-1.bin'], audio_path: null });
    const client = await buildEncryptedStorageFixture(entry, keys);

    const decryptStarted = createDeferred<void>();
    const allowDecryptFinish = createDeferred<ArrayBuffer>();
    const subtle = crypto.subtle;
    vi.spyOn(subtle, 'decrypt').mockImplementationOnce(async () => {
      decryptStarted.resolve();
      return await allowDecryptFinish.promise;
    });

    const controller = new AbortController();
    let sessionValid = true;
    const resolvePromise = resolveDiaryEntryMedia({
      entry,
      userId: 'user-1',
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
      signal: controller.signal,
      isSessionValid: () => sessionValid,
    });

    await decryptStarted.promise;

    // Lock synchronously while subtle.decrypt is running inside WebCrypto
    sessionValid = false;
    keys.clear();
    controller.abort();

    // Even if WebCrypto finishes decrypting the ciphertext afterward, it must not produce a Blob URL
    allowDecryptFinish.resolve(utf8ToBytes('decrypted-image-bytes').buffer as ArrayBuffer);

    await expect(resolvePromise).rejects.toThrow();
    expect(createdUrls).toHaveLength(0);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('5. component unmount during download aborts/prevents state publication and cleans up resources', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();
    const audioDeferred = createDeferred<Blob>();
    const client = await buildEncryptedStorageFixture(
      entry,
      keys,
      new Map([[entry.audio_path!, audioDeferred.promise]]),
    );

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    let hydratePromise!: Promise<{ cancelled: boolean }>;
    await act(async () => {
      hydratePromise = hook.result.hydrateMedia(entry, 'user-1');
      await Promise.resolve();
      await Promise.resolve();
    });

    await hook.unmount();

    const outcome = await hydratePromise;
    expect(outcome.cancelled).toBe(true);
    expect(activeUrlTracker.size).toBe(0);

    // Late resolution after unmount creates zero additional URLs
    const countBeforeLate = createdUrls.length;
    const { encryptedBlob } = await encryptMediaBlob({
      sessionKeys: keys,
      userId: 'user-1',
      entryId: entry.id,
      storagePath: entry.audio_path!,
      kind: 'audio',
      blob: new Blob([utf8ToBytes('late-audio')], { type: 'audio/webm' }),
      resolvedMimeType: 'audio/webm',
    });
    await act(async () => {
      audioDeferred.resolve(encryptedBlob);
      await Promise.resolve();
    });
    expect(createdUrls.length).toBe(countBeforeLate);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('6. component unmount during decryption prevents URL creation or state publication', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry({
      photo_paths: ['user-1/enc/entry-1/photo-1.bin'],
      audio_path: null,
    });
    const client = await buildEncryptedStorageFixture(entry, keys);

    const decryptStarted = createDeferred<void>();
    const decryptFinish = createDeferred<ArrayBuffer>();
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async () => {
      decryptStarted.resolve();
      return await decryptFinish.promise;
    });

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    const hydratePromise = hook.result.hydrateMedia(entry, 'user-1');
    await decryptStarted.promise;

    await hook.unmount();

    const outcome = await hydratePromise;
    expect(outcome.cancelled).toBe(true);

    decryptFinish.resolve(utf8ToBytes('secret-photo-bytes').buffer as ArrayBuffer);
    await Promise.resolve();
    await Promise.resolve();

    expect(createdUrls).toHaveLength(0);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('7. navigation/replacement of media revokes previous URLs before loading replacement entry', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entryA = makeEncryptedEntry({
      id: 'entry-A',
      photo_paths: ['user-1/enc/entry-A/photo-a.bin'],
      audio_path: null,
      media_metadata: {
        'user-1/enc/entry-A/photo-a.bin': { kind: 'photo', mime_type: 'image/png', size_bytes: 12 },
      },
    });
    const entryB = makeEncryptedEntry({
      id: 'entry-B',
      photo_paths: ['user-1/enc/entry-B/photo-b.bin'],
      audio_path: null,
      media_metadata: {
        'user-1/enc/entry-B/photo-b.bin': { kind: 'photo', mime_type: 'image/png', size_bytes: 12 },
      },
    });
    const clientA = await buildEncryptedStorageFixture(entryA, keys);
    const clientB = await buildEncryptedStorageFixture(entryB, keys);

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: clientA,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.hydrateMedia(entryA, 'user-1');
    });
    expect(hook.result.signedPhotos[0].url).toBe('blob:diarine-test-1');
    expect(activeUrlTracker.has('blob:diarine-test-1')).toBe(true);

    await hook.rerender({ clientOverride: clientB });
    await act(async () => {
      await hook.result.hydrateMedia(entryB, 'user-1');
    });

    expect(revokedUrls).toContain('blob:diarine-test-1');
    expect(activeUrlTracker.has('blob:diarine-test-1')).toBe(false);
    expect(hook.result.signedPhotos[0].url).toBe('blob:diarine-test-2');
    expect(activeUrlTracker.has('blob:diarine-test-2')).toBe(true);
  });

  it('8. late asynchronous completion after lock cannot recreate a URL', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry({
      photo_paths: ['user-1/enc/entry-1/photo-1.bin'],
      audio_path: null,
    });
    const { encryptedBlob } = await encryptMediaBlob({
      sessionKeys: keys,
      userId: 'user-1',
      entryId: entry.id,
      storagePath: entry.photo_paths[0],
      kind: 'photo',
      blob: new Blob([utf8ToBytes('photo-bytes')], { type: 'image/png' }),
      resolvedMimeType: 'image/png',
    });

    const downloadDeferred = createDeferred<Blob>();
    const client = await buildEncryptedStorageFixture(
      entry,
      keys,
      new Map([[entry.photo_paths[0], downloadDeferred.promise]]),
    );

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    const pendingHydrate = hook.result.hydrateMedia(entry, 'user-1');
    keys.clear();
    await hook.rerender({
      lockStatus: 'locked',
      sessionKeys: null,
      e2ee: { e2eeEnabled: true, sessionKeys: null },
    });

    downloadDeferred.resolve(encryptedBlob);
    const res = await pendingHydrate;
    expect(res.cancelled).toBe(true);
    expect(createdUrls).toHaveLength(0);
    expect(hook.result.signedPhotos).toEqual([]);
  });

  it('9. lock -> unlock cycle cannot reuse a URL or stale operation from the previous session', async () => {
    const dmk = generateDiaryMasterKey();
    const session1Keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry({
      photo_paths: ['user-1/enc/entry-1/photo-1.bin'],
      audio_path: null,
    });
    const slowDownload = createDeferred<Blob>();
    const clientSlow = await buildEncryptedStorageFixture(
      entry,
      session1Keys,
      new Map([[entry.photo_paths[0], slowDownload.promise]]),
    );

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: session1Keys,
      e2ee: { e2eeEnabled: true, sessionKeys: session1Keys },
      clientOverride: clientSlow,
    });
    await hook.renderInitial();

    // Load and publish a URL in session 1 first
    const clientFast = await buildEncryptedStorageFixture(entry, session1Keys);
    await hook.rerender({ clientOverride: clientFast });
    await act(async () => {
      await hook.result.hydrateMedia(entry, 'user-1');
    });
    const session1Url = hook.result.signedPhotos[0].url;
    expect(session1Url).toBe('blob:diarine-test-1');

    // Start a second slow op still bound to session 1
    await hook.rerender({ clientOverride: clientSlow });
    let staleSession1Op!: Promise<{ cancelled: boolean }>;
    await act(async () => {
      staleSession1Op = hook.result.hydrateMedia(entry, 'user-1');
    });

    // Lock, then unlock with fresh session 2 keys
    session1Keys.clear();
    await hook.rerender({
      lockStatus: 'locked',
      sessionKeys: null,
      e2ee: { e2eeEnabled: true, sessionKeys: null },
    });
    expect(revokedUrls).toContain(session1Url);

    const session2Keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    await hook.rerender({
      lockStatus: 'unlocked',
      sessionKeys: session2Keys,
      e2ee: { e2eeEnabled: true, sessionKeys: session2Keys },
      clientOverride: clientFast,
    });

    // Previous session's URL must not be visible after re-unlock before fresh hydration
    expect(hook.result.signedPhotos).toEqual([]);

    // Resolve stale session 1 download while session 2 is unlocked -> must STILL be rejected!
    const { encryptedBlob } = await encryptMediaBlob({
      sessionKeys: session2Keys,
      userId: 'user-1',
      entryId: entry.id,
      storagePath: entry.photo_paths[0],
      kind: 'photo',
      blob: new Blob([utf8ToBytes('stale-data')], { type: 'image/png' }),
      resolvedMimeType: 'image/png',
    });
    slowDownload.resolve(encryptedBlob);
    const staleOutcome = await staleSession1Op;
    expect(staleOutcome.cancelled).toBe(true);
    expect(hook.result.signedPhotos).toEqual([]);

    // Fresh session 2 hydration creates a brand-new URL, never reusing session 1's URL
    await act(async () => {
      await hook.result.hydrateMedia(entry, 'user-1');
    });
    expect(hook.result.signedPhotos).toHaveLength(1);
    expect(hook.result.signedPhotos[0].url).not.toBe(session1Url);
  });

  it('10. DiaryEntryPage opens photos in in-app viewer (no target="_blank") and viewer close revokes its owned URL', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-page-1', 1);
    const entry = makeEncryptedEntry({
      id: 'entry-ui-1',
      user_id: 'user-page-1',
      photo_paths: ['user-page-1/enc/entry-ui-1/photo-1.bin'],
      audio_path: null,
      media_metadata: {
        'user-page-1/enc/entry-ui-1/photo-1.bin': {
          kind: 'photo',
          mime_type: 'image/png',
          size_bytes: 12,
        },
      },
    });
    const client = await buildEncryptedStorageFixture(entry, keys);

    lockState.status = 'unlocked';
    lockState.sessionKeys = keys;
    fetchEntryByIdMock.mockResolvedValue(entry);
    resolveDiaryMediaMock.mockImplementation((params) =>
      vi.importActual<typeof import('../../src/lib/diaryService.ts')>('../../src/lib/diaryService.ts').then(
        (mod) => mod.resolveDiaryEntryMedia({ ...params, clientOverride: client }),
      ),
    );

    const container = new FakeElement('div', fakeDocument);
    const root = createRoot(container as unknown as Element);
    rootsToUnmount.push(root);

    await act(async () => {
      root.render(React.createElement(DiaryEntryPage));
    });
    // Flush async fetch + decryption + state publication inside useEffect
    for (let tick = 0; tick < 20; tick += 1) {
      const btn = walkElements(
        container,
        (el) =>
          el.tagName === 'BUTTON' &&
          (el.getAttribute('aria-label') ?? '').includes('in-app viewer'),
      )[0];
      if (btn) break;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }

    // Confirm no external target="_blank" link exists for decrypted photos
    const blankLinks = walkElements(
      container,
      (el) => el.tagName === 'A' && el.getAttribute('target') === '_blank',
    );
    expect(blankLinks).toHaveLength(0);

    const openPhotoBtn = walkElements(
      container,
      (el) =>
        el.tagName === 'BUTTON' &&
        (el.getAttribute('aria-label') ?? '').includes('in-app viewer'),
    )[0];
    expect(openPhotoBtn).toBeDefined();
    expect(createdUrls).toEqual(['blob:diarine-test-1']);

    // Open in-app viewer modal
    await act(async () => {
      const props = getReactProps(openPhotoBtn);
      (props.onClick as () => void)();
    });

    expect(createdUrls).toEqual(['blob:diarine-test-1', 'blob:diarine-test-2']);
    const modal = walkElements(
      container,
      (el) => el.getAttribute('role') === 'dialog' && el.getAttribute('aria-label') === 'Private diary photo viewer',
    )[0];
    expect(modal).toBeDefined();

    // Close viewer modal -> dedicated viewer URL is immediately revoked
    const closeBtn = walkElements(
      modal,
      (el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === 'Close photo viewer',
    )[0];
    expect(closeBtn).toBeDefined();

    await act(async () => {
      const props = getReactProps(closeBtn);
      (props.onClick as () => void)();
    });

    expect(revokedUrls).toContain('blob:diarine-test-2');
    expect(activeUrlTracker.has('blob:diarine-test-2')).toBe(false);
    // Page thumbnail remains active while page is open & unlocked
    expect(activeUrlTracker.has('blob:diarine-test-1')).toBe(true);
    const modalAfterClose = walkElements(
      container,
      (el) => el.getAttribute('role') === 'dialog' && el.getAttribute('aria-label') === 'Private diary photo viewer',
    );
    expect(modalAfterClose).toHaveLength(0);

    // Unmounting DiaryEntryPage revokes the remaining thumbnail URL cleanly
    await act(async () => {
      root.unmount();
    });
    expect(revokedUrls).toContain('blob:diarine-test-1');
    expect(activeUrlTracker.size).toBe(0);
  });

  it('11. failed downloads and decryption errors do not leak partial blob URLs', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();

    // Case A: Photo 1 decrypts and creates URL #1, then photo 2 download fails
    const clientDownloadFail = await buildEncryptedStorageFixture(
      entry,
      keys,
      new Map([[entry.photo_paths[1], () => Promise.reject(new Error('Network 503'))]]),
    );

    await expect(
      resolveDiaryEntryMedia({
        entry,
        userId: 'user-1',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
        clientOverride: clientDownloadFail,
      }),
    ).rejects.toThrow(/Network 503/);

    expect(createdUrls).toHaveLength(1);
    expect(revokedUrls).toEqual(createdUrls);
    expect(activeUrlTracker.size).toBe(0);

    // Case B: Photo 1 succeeds (URL #2), then photo 2 has corrupted ciphertext
    const corruptClient = await buildEncryptedStorageFixture(
      entry,
      keys,
      new Map([[entry.photo_paths[1], new Blob([utf8ToBytes('corrupt-bytes')])]]),
    );

    await expect(
      resolveDiaryEntryMedia({
        entry,
        userId: 'user-1',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
        clientOverride: corruptClient,
      }),
    ).rejects.toThrow();

    expect(createdUrls).toHaveLength(2);
    expect(revokedUrls).toEqual(createdUrls);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('12. cancellation and repeated cleanup are safe and idempotent (URL.revokeObjectURL called once per URL)', async () => {
    const dmk = generateDiaryMasterKey();
    const keys = await createDmkSessionKeys(dmk, 'user-1', 1);
    const entry = makeEncryptedEntry();
    const client = await buildEncryptedStorageFixture(entry, keys);

    // Aborted before start -> zero work or URLs
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    await expect(
      downloadAndDecryptDiaryMedia({
        entry,
        path: entry.photo_paths[0],
        kind: 'photo',
        userId: 'user-1',
        e2ee: { e2eeEnabled: true, sessionKeys: keys },
        clientOverride: client,
        signal: alreadyAborted.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(createdUrls).toHaveLength(0);

    const hook = mountMediaHook({
      e2eeEnabled: true,
      lockStatus: 'unlocked',
      sessionKeys: keys,
      e2ee: { e2eeEnabled: true, sessionKeys: keys },
      clientOverride: client,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.hydrateMedia(entry, 'user-1');
    });
    expect(createdUrls).toHaveLength(3);

    await act(async () => {
      hook.result.clearMedia();
      hook.result.clearMedia();
      hook.result.closePhotoViewer();
    });
    await hook.unmount();

    expect(revokedUrls).toHaveLength(3);
    expect(new Set(revokedUrls).size).toBe(3);
    expect(activeUrlTracker.size).toBe(0);
  });

  it('13. preserves non-E2EE signed URLs without creating or revoking blob URLs', async () => {
    const legacyEntry: DiaryEntry = {
      id: 'entry-legacy-1',
      user_id: 'user-1',
      title: 'Legacy entry',
      content: 'Plaintext legacy entry',
      spoken_language: 'en-US',
      input_mode: 'text',
      mood_id: null,
      entry_date: '2026-12-06T09:00:00.000Z',
      audio_path: 'user-1/audio-legacy.webm',
      audio_duration_seconds: 5,
      photo_paths: ['user-1/photo-legacy.jpg'],
      is_favorite: false,
      is_pinned: false,
      encryption_version: 0,
      dmk_epoch: null,
      media_metadata: null,
      created_at: '2026-12-06T09:00:00.000Z',
      updated_at: '2026-12-06T09:00:00.000Z',
    };
    const client = makeMockStorageClient(new Map());

    const hook = mountMediaHook({
      e2eeEnabled: false,
      lockStatus: 'unconfigured',
      sessionKeys: null,
      e2ee: undefined,
      clientOverride: client,
    });
    await hook.renderInitial();

    await act(async () => {
      await hook.result.hydrateMedia(legacyEntry, 'user-1');
    });

    expect(createdUrls).toHaveLength(0);
    expect(hook.result.signedPhotos).toEqual([
      {
        path: 'user-1/photo-legacy.jpg',
        url: 'https://signed.example/user-1/photo-legacy.jpg',
        revokable: false,
      },
    ]);
    expect(hook.result.signedAudioUrl).toBe('https://signed.example/user-1/audio-legacy.webm');

    await act(async () => {
      hook.result.openPhotoViewer('user-1/photo-legacy.jpg');
    });
    expect(hook.result.viewerPhoto?.url).toBe('https://signed.example/user-1/photo-legacy.jpg');
    await act(async () => {
      hook.result.closePhotoViewer();
    });
    expect(revokedUrls).toHaveLength(0);
  });
});
