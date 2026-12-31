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
      kind: 'create_ai_page';
      label: string;
      detail: string;
      checked: boolean;
      sectionId: string | undefined;
      title: string;
      html: string;
      tags?: string[];
    }
  | {
      id: string;
      kind: 'create_section';
      label: string;
      detail: string;
      checked: boolean;
      name: string;
      tempKey: string;
    }
  | {
      id: string;
      kind: 'rename_section';
      label: string;
      detail: string;
      checked: boolean;
      sectionId: string;
      oldName: string;
      newName: string;
    }
  | {
      id: string;
      kind: 'reorder_sections';
      label: string;
      detail: string;
      checked: boolean;
      notebookId: string;
      orderedSectionIds: string[];
      previewNames: string[];
    }
  | {
      id: string;
      kind: 'organize_section_tree';
      label: string;
      detail: string;
      checked: boolean;
      sectionId: string;
      sectionName: string;
      entries: Array<{ pageId: string; parentId: string | null; order: number }>;
    }
  | {
      id: string;
      kind: 'rename_page';
      label: string;
      detail: string;
      checked: boolean;
      pageId: string;
      oldTitle: string;
      newTitle: string;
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
      isNewTag?: boolean;
    }
  | {
      id: string;
      kind: 'move_pages';
      label: string;
      detail: string;
      checked: boolean;
      pageIds: string[];
      targetSectionId: string;
      /** When targeting a newly proposed section created in the same plan. */
      targetSectionTempKey?: string;
    }
  | {
      id: string;
      kind: 'append_related_links';
      label: string;
      detail: string;
      checked: boolean;
      pageId: string;
      pageTitle: string;
      links: { pageId: string; title: string; reason?: string }[];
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
  pageTitles?: { id: string; prevTitle: string }[];
  sectionNames?: { id: string; prevName: string }[];
  sectionOrders?: { notebookId: string; prevOrderedIds: string[] }[];
  pageTrees?: {
    sectionId: string;
    prevEntries: Array<{ pageId: string; parentId: string | null; order: number }>;
  }[];
  pagePins?: { id: string; prevPinned: boolean }[];
  pageFavorites?: { id: string; prevFavorite: boolean }[];
  addedBlockIds?: string[];
  trashedNote?: boolean;
}
