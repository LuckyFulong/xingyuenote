import type { Snapshot } from './db';
import type { Notebook, Page, Section } from './types';

// Use deterministic IDs and a fixed seed timestamp so fresh installs across
// desktop and mobile start with a clean blank notebook and converge cleanly
// on first sync without creating duplicate copies or sample-note conflicts.
const SEED_TIME = Date.UTC(2026, 0, 1, 0, 0, 0);

export function buildSeed(): Snapshot {
  const notebook: Notebook = {
    id: 'nb-seed-default',
    name: '我的笔记本',
    color: '#0078D4',
    order: 1,
    createdAt: SEED_TIME,
  };

  const section: Section = {
    id: 'sec-seed-quick',
    notebookId: notebook.id,
    name: '快速笔记',
    color: '#0078D4',
    order: 1,
  };

  const page: Page = {
    id: 'pg-seed-blank',
    sectionId: section.id,
    title: '未命名页面',
    order: 1,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  };

  return {
    notebooks: [notebook],
    sections: [section],
    pages: [page],
    blocks: [],
  };
}
