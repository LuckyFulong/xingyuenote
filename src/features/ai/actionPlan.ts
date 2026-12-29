import type { PlannedBlockDraft, ReflowMode, ReflowUpdate } from './layout.ts';

export type AiProposalAction =
  | {
      id: string;
      kind: 'reflow_layout';
      label: string;
      detail: string;
      checked: boolean;
      pageId: string;
      mode: ReflowMode;
      updates: ReflowUpdate[];
      skippedLockedCount: number;
    }
  | {
      id: string;
      kind: 'create_overview_page';
      label: string;
      detail: string;
      checked: boolean;
      sectionId: string | undefined;
      title: string;
      drafts: PlannedBlockDraft[];
    }
  | {
      id: string;
      kind: 'update_tags';
      label: string;
      detail: string;
      checked: boolean;
      pageIds: string[];
      tags: string[];
      mode: 'add' | 'remove' | 'set';
    }
  | {
      id: string;
      kind: 'move_pages';
      label: string;
      detail: string;
      checked: boolean;
      pageIds: string[];
      targetSectionId: string;
    }
  | {
      id: string;
      kind: 'set_pin_or_favorite';
      label: string;
      detail: string;
      checked: boolean;
      pageIds: string[];
      target: 'pin' | 'favorite';
      value: boolean;
    }
  | {
      id: string;
      kind: 'trash_pages';
      label: string;
      detail: string;
      checked: boolean;
      pageIds: string[];
    };

export interface AiActionPlanCard {
  id: string;
  title: string;
  summary: string;
  actions: AiProposalAction[];
  applied?: boolean;
}

export interface AiUndoBatchRecord {
  label: string;
  blockPositions?: { id: string; x: number; y: number; width: number }[];
  pageTags?: { id: string; prevTags: string[] | undefined }[];
  pageSections?: { id: string; prevSectionId: string }[];
  pagePins?: { id: string; prevPinned: boolean }[];
  pageFavorites?: { id: string; prevFavorite: boolean }[];
  trashedNote?: boolean;
}
