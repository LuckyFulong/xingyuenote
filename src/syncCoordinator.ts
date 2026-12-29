import type { SyncOutcome } from './cloudSync';
import type { EntityConflict, EntityConflictResolution, PageConflict, PageConflictResolution } from './syncEngine';

export type SyncChannel = 'webdav' | 'onedrive' | 'localfolder' | 'lan';

export interface ActiveConflictsState {
  channel: SyncChannel;
  items: PageConflict[];
  entityItems: EntityConflict[];
  resolutions: Record<string, PageConflictResolution>;
  entityResolutions: Record<string, EntityConflictResolution>;
}

export interface SyncCoordinatorState {
  busy: boolean;
  manual: boolean;
  channel: SyncChannel | null;
  phase: string;
  status: string;
  pageConflicts: ActiveConflictsState | null;
  singleFileConflict: Extract<SyncOutcome, { status: 'conflict' }> | null;
}

let state: SyncCoordinatorState = {
  busy: false,
  manual: false,
  channel: null,
  phase: '',
  status: '',
  pageConflicts: null,
  singleFileConflict: null,
};

let activeAbortController: AbortController | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function getSyncCoordinatorState(): SyncCoordinatorState {
  return state;
}

export function subscribeSyncCoordinator(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateSyncCoordinator(patch: Partial<SyncCoordinatorState>): void {
  state = { ...state, ...patch };
  emit();
}

export function setPageConflictResolution(pageId: string, resolution: PageConflictResolution): void {
  if (!state.pageConflicts) return;
  state = {
    ...state,
    pageConflicts: {
      ...state.pageConflicts,
      resolutions: { ...state.pageConflicts.resolutions, [pageId]: resolution },
    },
  };
  emit();
}

export function setEntityConflictResolution(entityId: string, resolution: EntityConflictResolution): void {
  if (!state.pageConflicts) return;
  state = {
    ...state,
    pageConflicts: {
      ...state.pageConflicts,
      entityResolutions: { ...state.pageConflicts.entityResolutions, [entityId]: resolution },
    },
  };
  emit();
}

export function cancelActiveSync(): void {
  if (!state.busy || !activeAbortController) return;
  activeAbortController.abort();
  state = {
    ...state,
    phase: '正在取消同步…',
  };
  emit();
}

export function promoteActiveSyncToManual(): void {
  if (!state.busy || state.manual) return;
  state = { ...state, manual: true };
  emit();
}

export async function runExclusiveSync(
  channel: SyncChannel,
  initialPhase: string,
  task: (ctx: { signal: AbortSignal; setPhase: (phase: string) => void }) => Promise<void>,
  options?: { manual?: boolean },
): Promise<boolean> {
  if (state.busy) {
    return false;
  }
  const controller = new AbortController();
  activeAbortController = controller;
  state = {
    ...state,
    busy: true,
    manual: Boolean(options?.manual),
    channel,
    phase: initialPhase,
  };
  emit();
  try {
    await task({
      signal: controller.signal,
      setPhase: (phase) => {
        if (activeAbortController === controller) {
          state = { ...state, phase };
          emit();
        }
      },
    });
    return true;
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
      state = { ...state, busy: false, manual: false, phase: '' };
      emit();
    }
  }
}
