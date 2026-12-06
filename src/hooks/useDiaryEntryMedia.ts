import { useCallback, useEffect, useRef, useState } from 'react';
import type { DmkSessionKeys } from '../crypto/index.ts';
import type { DiaryLockStatus } from '../contexts/useDiaryLock.ts';
import {
  isMediaAbortError,
  resolveDiaryEntryMedia,
  type DiaryE2eeContext,
  type ResolvedDiaryMediaItem,
} from '../lib/diaryService.ts';
import type { requireSupabase } from '../lib/supabase.ts';
import type { DiaryEntry } from '../types/database.ts';

type SupabaseClientLike = ReturnType<typeof requireSupabase>;

export interface SignedPhotoItem {
  readonly path: string;
  readonly url: string;
  readonly revokable: boolean;
}

export interface MediaViewerItem {
  readonly path: string;
  readonly url: string;
  readonly revokable: boolean;
}

export interface UseDiaryEntryMediaOptions {
  e2eeEnabled: boolean;
  lockStatus: DiaryLockStatus;
  sessionKeys: DmkSessionKeys | null;
  e2ee?: DiaryE2eeContext;
  clientOverride?: SupabaseClientLike;
}

interface InternalMediaState {
  readonly photos: SignedPhotoItem[];
  readonly audioUrl: string | null;
  readonly ownerKeys: DmkSessionKeys | null;
  readonly sessionGen: number;
}

interface InternalViewerState {
  readonly photo: MediaViewerItem;
  readonly ownerKeys: DmkSessionKeys | null;
  readonly sessionGen: number;
}

const EMPTY_MEDIA_STATE: InternalMediaState = {
  photos: [],
  audioUrl: null,
  ownerKeys: null,
  sessionGen: -1,
};

function isSessionUnlockedAndIntact(
  e2eeEnabled: boolean,
  lockStatus: DiaryLockStatus,
  sessionKeys: DmkSessionKeys | null,
): boolean {
  if (!e2eeEnabled) return true;
  return lockStatus === 'unlocked' && Boolean(sessionKeys) && !sessionKeys!.isCleared();
}

function revokeResolvedItems(resolved: {
  photos: ResolvedDiaryMediaItem[];
  audio: ResolvedDiaryMediaItem | null;
}): void {
  for (const item of resolved.photos) {
    if (item.revokable) {
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        // ignore revoke errors
      }
    }
  }
  if (resolved.audio?.revokable) {
    try {
      URL.revokeObjectURL(resolved.audio.url);
    } catch {
      // ignore revoke errors
    }
  }
}

export function useDiaryEntryMedia({
  e2eeEnabled,
  lockStatus,
  sessionKeys,
  e2ee,
  clientOverride,
}: UseDiaryEntryMediaOptions) {
  const [mediaState, setMediaState] = useState<InternalMediaState>(EMPTY_MEDIA_STATE);
  const [viewerState, setViewerState] = useState<InternalViewerState | null>(null);

  const mountedRef = useRef<boolean>(true);
  const operationSeqRef = useRef<number>(0);
  const sessionGenerationRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUrlsRef = useRef<Set<string>>(new Set());
  const viewerUrlRef = useRef<string | null>(null);
  const photoBlobsRef = useRef<Map<string, Blob>>(new Map());

  const latestRef = useRef({
    e2eeEnabled,
    lockStatus,
    sessionKeys,
    e2ee,
    clientOverride,
  });

  const prevSessionSigRef = useRef<{
    e2eeEnabled: boolean;
    lockStatus: DiaryLockStatus;
    sessionKeys: DmkSessionKeys | null;
  }>({
    e2eeEnabled,
    lockStatus,
    sessionKeys,
  });

  const revokeUrlOnce = useCallback((url: string | null | undefined) => {
    if (!url) return;
    if (activeUrlsRef.current.delete(url)) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore revoke errors
      }
    }
  }, []);

  const revokeAllOwnedResources = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (viewerUrlRef.current) {
      revokeUrlOnce(viewerUrlRef.current);
      viewerUrlRef.current = null;
    }
    const urls = Array.from(activeUrlsRef.current);
    for (const url of urls) {
      revokeUrlOnce(url);
    }
    activeUrlsRef.current.clear();
    photoBlobsRef.current.clear();
  }, [revokeUrlOnce]);

  // Mount / unmount lifecycle cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      operationSeqRef.current += 1;
      sessionGenerationRef.current += 1;
      revokeAllOwnedResources();
    };
  }, [revokeAllOwnedResources]);

  // Synchronize latest props and immediately revoke resources on lock / session rotation
  useEffect(() => {
    latestRef.current = {
      e2eeEnabled,
      lockStatus,
      sessionKeys,
      e2ee,
      clientOverride,
    };

    const prev = prevSessionSigRef.current;
    const unlockedNow = isSessionUnlockedAndIntact(e2eeEnabled, lockStatus, sessionKeys);
    const prevUnlocked = isSessionUnlockedAndIntact(
      prev.e2eeEnabled,
      prev.lockStatus,
      prev.sessionKeys,
    );
    const sessionChanged =
      prev.e2eeEnabled !== e2eeEnabled ||
      prev.sessionKeys !== sessionKeys ||
      prevUnlocked !== unlockedNow ||
      !unlockedNow;

    prevSessionSigRef.current = { e2eeEnabled, lockStatus, sessionKeys };

    if (sessionChanged) {
      sessionGenerationRef.current += 1;
      const opAfterInvalidation = ++operationSeqRef.current;
      revokeAllOwnedResources();

      queueMicrotask(() => {
        if (mountedRef.current && operationSeqRef.current === opAfterInvalidation) {
          setMediaState(EMPTY_MEDIA_STATE);
          setViewerState(null);
        }
      });
    }
  }, [e2eeEnabled, lockStatus, sessionKeys, e2ee, clientOverride, revokeAllOwnedResources]);

  const isOperationStillValid = useCallback(
    (
      opSeq: number,
      capturedSessionGen: number,
      capturedKeys: DmkSessionKeys | null,
      capturedEnabled: boolean,
    ): boolean => {
      if (!mountedRef.current) return false;
      if (operationSeqRef.current !== opSeq) return false;
      if (sessionGenerationRef.current !== capturedSessionGen) return false;

      const current = latestRef.current;
      if (current.e2eeEnabled !== capturedEnabled) return false;
      if (capturedEnabled) {
        if (
          current.lockStatus !== 'unlocked' ||
          !capturedKeys ||
          capturedKeys.isCleared() ||
          current.sessionKeys !== capturedKeys
        ) {
          return false;
        }
      }
      return true;
    },
    [],
  );

  const clearMedia = useCallback(() => {
    operationSeqRef.current += 1;
    revokeAllOwnedResources();
    if (mountedRef.current) {
      setMediaState(EMPTY_MEDIA_STATE);
      setViewerState(null);
    }
  }, [revokeAllOwnedResources]);

  const hydrateMedia = useCallback(
    async (
      row: DiaryEntry,
      ownerId: string,
    ): Promise<{ cancelled: boolean }> => {
      const opSeq = ++operationSeqRef.current;
      const capturedSessionGen = sessionGenerationRef.current;
      const current = latestRef.current;
      const capturedEnabled = current.e2eeEnabled;
      const capturedKeys = current.sessionKeys;
      const capturedE2ee = current.e2ee;
      const capturedClient = current.clientOverride;

      revokeAllOwnedResources();
      if (mountedRef.current) {
        setMediaState(EMPTY_MEDIA_STATE);
        setViewerState(null);
      }

      if (
        !isOperationStillValid(
          opSeq,
          capturedSessionGen,
          capturedKeys,
          capturedEnabled,
        )
      ) {
        return { cancelled: true };
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const resolved = await resolveDiaryEntryMedia({
          entry: row,
          userId: ownerId,
          e2ee: capturedE2ee,
          clientOverride: capturedClient,
          signal: controller.signal,
          isSessionValid: () =>
            isOperationStillValid(
              opSeq,
              capturedSessionGen,
              capturedKeys,
              capturedEnabled,
            ),
        });

        if (
          controller.signal.aborted ||
          !isOperationStillValid(
            opSeq,
            capturedSessionGen,
            capturedKeys,
            capturedEnabled,
          )
        ) {
          revokeResolvedItems(resolved);
          return { cancelled: true };
        }

        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }

        const nextUrls: string[] = [];
        for (const item of resolved.photos) {
          if (item.revokable) {
            nextUrls.push(item.url);
            if (item.blob) {
              photoBlobsRef.current.set(item.path, item.blob);
            }
          }
        }
        if (resolved.audio?.revokable) {
          nextUrls.push(resolved.audio.url);
        }
        for (const u of nextUrls) {
          activeUrlsRef.current.add(u);
        }

        setMediaState({
          photos: resolved.photos.map((p) => ({
            path: p.path,
            url: p.url,
            revokable: p.revokable,
          })),
          audioUrl: resolved.audio?.url ?? null,
          ownerKeys: capturedKeys,
          sessionGen: capturedSessionGen,
        });

        return { cancelled: false };
      } catch (err) {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (
          isMediaAbortError(err) ||
          controller.signal.aborted ||
          !isOperationStillValid(
            opSeq,
            capturedSessionGen,
            capturedKeys,
            capturedEnabled,
          )
        ) {
          return { cancelled: true };
        }
        throw err;
      }
    },
    [isOperationStillValid, revokeAllOwnedResources],
  );

  const openPhotoViewer = useCallback(
    (path: string) => {
      const current = latestRef.current;
      if (
        !mountedRef.current ||
        !isSessionUnlockedAndIntact(
          current.e2eeEnabled,
          current.lockStatus,
          current.sessionKeys,
        )
      ) {
        return;
      }

      if (viewerUrlRef.current) {
        revokeUrlOnce(viewerUrlRef.current);
        viewerUrlRef.current = null;
      }

      const target = mediaState.photos.find((p) => p.path === path);
      if (!target) {
        setViewerState(null);
        return;
      }

      const capturedKeys = current.sessionKeys;
      const capturedSessionGen = sessionGenerationRef.current;

      if (!target.revokable) {
        setViewerState({
          photo: { path: target.path, url: target.url, revokable: false },
          ownerKeys: capturedKeys,
          sessionGen: capturedSessionGen,
        });
        return;
      }

      const blob = photoBlobsRef.current.get(path);
      if (
        !blob ||
        (current.e2eeEnabled && (!capturedKeys || capturedKeys.isCleared()))
      ) {
        setViewerState(null);
        return;
      }

      const viewerUrl = URL.createObjectURL(blob);
      activeUrlsRef.current.add(viewerUrl);
      viewerUrlRef.current = viewerUrl;

      setViewerState({
        photo: { path: target.path, url: viewerUrl, revokable: true },
        ownerKeys: capturedKeys,
        sessionGen: capturedSessionGen,
      });
    },
    [mediaState.photos, revokeUrlOnce],
  );

  const closePhotoViewer = useCallback(() => {
    if (viewerUrlRef.current) {
      revokeUrlOnce(viewerUrlRef.current);
      viewerUrlRef.current = null;
    }
    if (mountedRef.current) {
      setViewerState(null);
    }
  }, [revokeUrlOnce]);

  const canExposeNow = isSessionUnlockedAndIntact(
    e2eeEnabled,
    lockStatus,
    sessionKeys,
  );
  const mediaMatchesSession =
    canExposeNow && (!e2eeEnabled || mediaState.ownerKeys === sessionKeys);
  const viewerMatchesSession =
    canExposeNow &&
    Boolean(viewerState) &&
    (!e2eeEnabled || viewerState!.ownerKeys === sessionKeys);

  return {
    signedPhotos: mediaMatchesSession ? mediaState.photos : [],
    signedAudioUrl: mediaMatchesSession ? mediaState.audioUrl : null,
    viewerPhoto: viewerMatchesSession ? viewerState!.photo : null,
    hydrateMedia,
    clearMedia,
    openPhotoViewer,
    closePhotoViewer,
  };
}
