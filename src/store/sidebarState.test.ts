import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeEnsureNarrowDrawerOpen,
  computeLeaveMindmapPatch,
  computeSmartSidebarToggle,
  computeToggleMindmap,
  computeTogglePagePanel,
  computeToggleRail,
  getVisibleLeftSidebarCount,
  hasAnyLeftSidebarOpen,
  type SidebarStateSlice,
} from './sidebarState.ts';

function makeState(overrides: Partial<SidebarStateSlice> = {}): SidebarStateSlice {
  return {
    railOpen: true,
    pagePanelOpen: true,
    mindmapOpen: false,
    trashOpen: false,
    trashSidebarOpen: true,
    sidebarLastExpanded: { railOpen: true, pagePanelOpen: true },
    mindmapSavedPagePanelOpen: null,
    ...overrides,
  };
}

function apply(state: SidebarStateSlice, patch: Partial<SidebarStateSlice>): SidebarStateSlice {
  return { ...state, ...patch };
}

test('getVisibleLeftSidebarCount and hasAnyLeftSidebarOpen reflect layout and trash mode', () => {
  assert.equal(getVisibleLeftSidebarCount(makeState(), true), 2);
  assert.equal(getVisibleLeftSidebarCount(makeState({ railOpen: false }), true), 1);
  assert.equal(getVisibleLeftSidebarCount(makeState({ railOpen: false, pagePanelOpen: false }), true), 0);
  assert.equal(getVisibleLeftSidebarCount(makeState({ railOpen: true, pagePanelOpen: true }), false), 1);
  assert.equal(getVisibleLeftSidebarCount(makeState({ railOpen: true, pagePanelOpen: false }), false), 0);
  assert.equal(hasAnyLeftSidebarOpen(makeState({ trashOpen: true, trashSidebarOpen: true, railOpen: false, pagePanelOpen: false }), true), true);
  assert.equal(hasAnyLeftSidebarOpen(makeState({ trashOpen: true, trashSidebarOpen: false }), true), false);
});

test('3-column smart toggle collapses all and restores exact last expanded combination', () => {
  let s = makeState({ railOpen: true, pagePanelOpen: true });
  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, false);
  assert.deepEqual(s.sidebarLastExpanded, { railOpen: true, pagePanelOpen: true });

  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, true);
  assert.equal(s.pagePanelOpen, true);

  // Partial state memory: only pagePanelOpen was open
  s = makeState({ railOpen: false, pagePanelOpen: true });
  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, false);
  assert.deepEqual(s.sidebarLastExpanded, { railOpen: false, pagePanelOpen: true });

  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, true);
});

test('manual close of last remaining panel records it for smart restore', () => {
  let s = makeState({ railOpen: true, pagePanelOpen: false });
  s = apply(s, computeToggleRail(s));
  assert.equal(s.railOpen, false);
  assert.deepEqual(s.sidebarLastExpanded, { railOpen: true, pagePanelOpen: false });

  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, true);
  assert.equal(s.pagePanelOpen, false);

  s = makeState({ railOpen: false, pagePanelOpen: true });
  s = apply(s, computeTogglePagePanel(s));
  assert.equal(s.pagePanelOpen, false);
  assert.deepEqual(s.sidebarLastExpanded, { railOpen: false, pagePanelOpen: true });

  s = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, true);
});

test('smart restore falls back to both open when memory is unexpectedly all-false', () => {
  const s = makeState({
    railOpen: false,
    pagePanelOpen: false,
    sidebarLastExpanded: { railOpen: false, pagePanelOpen: false },
  });
  const next = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(next.railOpen, true);
  assert.equal(next.pagePanelOpen, true);
});

test('2-column smart toggle leaves railOpen untouched', () => {
  let s = makeState({ railOpen: false, pagePanelOpen: true });
  s = apply(s, computeSmartSidebarToggle(s, false));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, false);

  s = apply(s, computeSmartSidebarToggle(s, false));
  assert.equal(s.railOpen, false);
  assert.equal(s.pagePanelOpen, true);
});

test('mindmap auto-folds pagePanelOpen on open and restores on close', () => {
  let s = makeState({ railOpen: true, pagePanelOpen: true, mindmapOpen: false });
  const openPatch = computeToggleMindmap(s, true);
  assert.equal(openPatch.mindmapOpen, true);
  assert.equal(openPatch.pagePanelOpen, false);
  assert.equal(openPatch.mindmapSavedPagePanelOpen, true);
  s = apply(s, openPatch);

  const closePatch = computeToggleMindmap(s, false);
  assert.equal(closePatch.mindmapOpen, false);
  assert.equal(closePatch.pagePanelOpen, true);
  assert.equal(closePatch.mindmapSavedPagePanelOpen, null);
});

test('mindmap respects already-closed pagePanelOpen', () => {
  let s = makeState({ railOpen: true, pagePanelOpen: false, mindmapOpen: false });
  s = apply(s, computeToggleMindmap(s, true));
  assert.equal(s.mindmapOpen, true);
  assert.equal(s.pagePanelOpen, false);
  assert.equal(s.mindmapSavedPagePanelOpen, false);

  s = apply(s, computeToggleMindmap(s, false));
  assert.equal(s.mindmapOpen, false);
  assert.equal(s.pagePanelOpen, false);
  assert.equal(s.mindmapSavedPagePanelOpen, null);
});

test('manual pagePanel toggle during mindmap overrides saved restore state', () => {
  let s = makeState({ pagePanelOpen: true, mindmapOpen: false });
  s = apply(s, computeToggleMindmap(s, true));
  assert.equal(s.pagePanelOpen, false);
  assert.equal(s.mindmapSavedPagePanelOpen, true);

  s = apply(s, computeTogglePagePanel(s, true));
  assert.equal(s.pagePanelOpen, true);
  assert.equal(s.mindmapSavedPagePanelOpen, null);

  s = apply(s, computeTogglePagePanel(s, false));
  assert.equal(s.pagePanelOpen, false);
  assert.equal(s.mindmapSavedPagePanelOpen, null);

  s = apply(s, computeToggleMindmap(s, false));
  assert.equal(s.mindmapOpen, false);
  assert.equal(s.pagePanelOpen, false);
});

test('computeLeaveMindmapPatch restores pagePanelOpen when jumping to gallery or trash', () => {
  const s = makeState({
    mindmapOpen: true,
    pagePanelOpen: false,
    mindmapSavedPagePanelOpen: true,
  });
  const patch = computeLeaveMindmapPatch(s);
  assert.deepEqual(patch, {
    mindmapOpen: false,
    pagePanelOpen: true,
    mindmapSavedPagePanelOpen: null,
  });
  assert.deepEqual(computeLeaveMindmapPatch(makeState({ mindmapOpen: false })), {});
});

test('trash sidebar toggle is isolated from regular sidebars', () => {
  const s = makeState({
    trashOpen: true,
    trashSidebarOpen: true,
    railOpen: false,
    pagePanelOpen: false,
  });
  const closed = apply(s, computeSmartSidebarToggle(s, true));
  assert.equal(closed.trashSidebarOpen, false);
  assert.equal(closed.railOpen, false);
  assert.equal(closed.pagePanelOpen, false);

  const reopened = apply(closed, computeSmartSidebarToggle(closed, true));
  assert.equal(reopened.trashSidebarOpen, true);
  assert.equal(reopened.railOpen, false);
  assert.equal(reopened.pagePanelOpen, false);
});

test('computeEnsureNarrowDrawerOpen avoids opening an empty narrow drawer', () => {
  const allClosed = makeState({
    railOpen: false,
    pagePanelOpen: false,
    sidebarLastExpanded: { railOpen: false, pagePanelOpen: true },
  });
  assert.deepEqual(computeEnsureNarrowDrawerOpen(allClosed, true), {
    railOpen: false,
    pagePanelOpen: true,
  });
  assert.deepEqual(computeEnsureNarrowDrawerOpen(makeState({ railOpen: true, pagePanelOpen: false }), true), {});
  assert.deepEqual(computeEnsureNarrowDrawerOpen(makeState({ trashOpen: true, trashSidebarOpen: false }), true), {
    trashSidebarOpen: true,
  });
});
