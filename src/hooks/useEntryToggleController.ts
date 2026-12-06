import { useCallback, useEffect, useRef } from 'react';
import type { EntryBooleanToggleResult } from '../lib/diaryService.ts';
import type { DiaryEntry } from '../types/database.ts';

export type ToggleableEntryField = 'is_favorite' | 'is_pinned';

export interface ToggleFieldOutcome {
  readonly status: 'committed' | 'superseded' | 'rolled_back' | 'unmounted';
  readonly nextValue?: boolean;
  readonly error?: unknown;
}

/**
 * Coordinates optimistic UI toggles for `is_favorite` and `is_pinned` per `(entryId, field)`:
 * - Computes `nextValue` from latest in-flight intent rather than stale React closures.
 * - Never modifies fields other than the toggled one via functional updates.
 * - Ignores stale async completions/errors when superseded by a newer click or unmount.
 */
export function useEntryToggleController() {
  const mountedRef = useRef<boolean>(true);
  const seqRef = useRef<Map<string, number>>(new Map());
  const committedSeqRef = useRef<Map<string, number>>(new Map());
  const pendingTargetRef = useRef<Map<string, boolean>>(new Map());
  const baselineRef = useRef<Map<string, boolean>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const executeToggle = useCallback(
    async (params: {
      entry: DiaryEntry;
      field: ToggleableEntryField;
      applyFieldState: (entryId: string, field: ToggleableEntryField, value: boolean) => void;
      persist: (entryId: string, nextValue: boolean) => Promise<EntryBooleanToggleResult | void>;
    }): Promise<ToggleFieldOutcome> => {
      const { entry, field, applyFieldState, persist } = params;
      const key = `${entry.id}:${field}`;
      const currentEffective = pendingTargetRef.current.has(key)
        ? pendingTargetRef.current.get(key)!
        : Boolean(entry[field]);

      if (!pendingTargetRef.current.has(key)) {
        baselineRef.current.set(key, Boolean(entry[field]));
      }

      const nextValue = !currentEffective;
      pendingTargetRef.current.set(key, nextValue);
      const mySeq = (seqRef.current.get(key) ?? 0) + 1;
      seqRef.current.set(key, mySeq);

      applyFieldState(entry.id, field, nextValue);

      try {
        const result = await persist(entry.id, nextValue);
        if (!mountedRef.current) {
          return { status: 'unmounted' };
        }

        const committedValue = result ? Boolean(result[field]) : nextValue;
        const lastCommittedSeq = committedSeqRef.current.get(key) ?? 0;
        if (mySeq > lastCommittedSeq) {
          committedSeqRef.current.set(key, mySeq);
          baselineRef.current.set(key, committedValue);
        }

        if (seqRef.current.get(key) !== mySeq) {
          return { status: 'superseded' };
        }

        pendingTargetRef.current.delete(key);
        applyFieldState(entry.id, field, committedValue);
        return { status: 'committed', nextValue: committedValue };
      } catch (err) {
        if (!mountedRef.current) {
          return { status: 'unmounted' };
        }

        if (seqRef.current.get(key) !== mySeq) {
          return { status: 'superseded' };
        }

        const rollbackValue = baselineRef.current.get(key) ?? !nextValue;
        pendingTargetRef.current.delete(key);
        applyFieldState(entry.id, field, rollbackValue);
        return { status: 'rolled_back', nextValue: rollbackValue, error: err };
      }
    },
    [],
  );

  return { executeToggle };
}
