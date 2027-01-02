export interface SidebarExpandedMemory {
  railOpen: boolean;
  pagePanelOpen: boolean;
}

export interface SidebarStateSlice {
  railOpen: boolean;
  pagePanelOpen: boolean;
  mindmapOpen: boolean;
  trashOpen: boolean;
  trashSidebarOpen: boolean;
  sidebarLastExpanded: SidebarExpandedMemory;
  mindmapSavedPagePanelOpen: boolean | null;
}

export function getVisibleLeftSidebarCount(
  state: Pick<SidebarStateSlice, 'railOpen' | 'pagePanelOpen' | 'trashOpen' | 'trashSidebarOpen'>,
  isSidebarLayout: boolean,
): number {
  if (state.trashOpen) return state.trashSidebarOpen ? 1 : 0;
  if (isSidebarLayout) return (state.railOpen ? 1 : 0) + (state.pagePanelOpen ? 1 : 0);
  return state.pagePanelOpen ? 1 : 0;
}

export function hasAnyLeftSidebarOpen(
  state: Pick<SidebarStateSlice, 'railOpen' | 'pagePanelOpen' | 'trashOpen' | 'trashSidebarOpen'>,
  isSidebarLayout: boolean,
): boolean {
  return getVisibleLeftSidebarCount(state, isSidebarLayout) > 0;
}

export function computeToggleRail(
  state: SidebarStateSlice,
  force?: boolean,
): Partial<SidebarStateSlice> {
  const nextRail = force ?? !state.railOpen;
  if (nextRail === state.railOpen) return {};
  const closingLast = !nextRail && !state.pagePanelOpen;
  return {
    railOpen: nextRail,
    ...(closingLast ? { sidebarLastExpanded: { railOpen: true, pagePanelOpen: false } } : {}),
  };
}

export function computeTogglePagePanel(
  state: SidebarStateSlice,
  force?: boolean,
): Partial<SidebarStateSlice> {
  const nextPage = force ?? !state.pagePanelOpen;
  if (nextPage === state.pagePanelOpen) return {};
  const closingLast = !nextPage && !state.railOpen;
  return {
    pagePanelOpen: nextPage,
    ...(state.mindmapOpen ? { mindmapSavedPagePanelOpen: null } : {}),
    ...(closingLast ? { sidebarLastExpanded: { railOpen: false, pagePanelOpen: true } } : {}),
  };
}

export function computeSmartSidebarToggle(
  state: SidebarStateSlice,
  isSidebarLayout: boolean,
): Partial<SidebarStateSlice> {
  if (state.trashOpen) {
    return { trashSidebarOpen: !state.trashSidebarOpen };
  }

  if (isSidebarLayout) {
    if (state.railOpen || state.pagePanelOpen) {
      return {
        railOpen: false,
        pagePanelOpen: false,
        sidebarLastExpanded: {
          railOpen: state.railOpen,
          pagePanelOpen: state.pagePanelOpen,
        },
      };
    }

    let nextRail = state.sidebarLastExpanded.railOpen;
    let nextPage = state.sidebarLastExpanded.pagePanelOpen;
    if (!nextRail && !nextPage) {
      nextRail = true;
      nextPage = true;
    }

    return {
      railOpen: nextRail,
      pagePanelOpen: nextPage,
      ...(state.mindmapOpen && nextPage ? { mindmapSavedPagePanelOpen: null } : {}),
    };
  }

  if (state.pagePanelOpen) {
    return {
      pagePanelOpen: false,
      sidebarLastExpanded: { ...state.sidebarLastExpanded, pagePanelOpen: true },
      ...(state.mindmapOpen ? { mindmapSavedPagePanelOpen: null } : {}),
    };
  }

  return {
    pagePanelOpen: true,
    ...(state.mindmapOpen ? { mindmapSavedPagePanelOpen: null } : {}),
  };
}

export function computeEnsureNarrowDrawerOpen(
  state: SidebarStateSlice,
  isSidebarLayout: boolean,
): Partial<SidebarStateSlice> {
  if (state.trashOpen) {
    return state.trashSidebarOpen ? {} : { trashSidebarOpen: true };
  }
  if (hasAnyLeftSidebarOpen(state, isSidebarLayout)) {
    return {};
  }
  return computeSmartSidebarToggle(state, isSidebarLayout);
}

export function computeToggleMindmap(
  state: SidebarStateSlice,
  open?: boolean,
): Partial<SidebarStateSlice> & { trashOpen?: false; galleryOpen?: false } {
  const next = open ?? !state.mindmapOpen;
  if (next === state.mindmapOpen) {
    if (next) return { mindmapOpen: true, trashOpen: false, galleryOpen: false };
    return {};
  }

  if (next) {
    return {
      mindmapOpen: true,
      trashOpen: false,
      galleryOpen: false,
      mindmapSavedPagePanelOpen: state.pagePanelOpen,
      pagePanelOpen: false,
    };
  }

  return {
    mindmapOpen: false,
    pagePanelOpen: state.mindmapSavedPagePanelOpen !== null
      ? state.mindmapSavedPagePanelOpen
      : state.pagePanelOpen,
    mindmapSavedPagePanelOpen: null,
  };
}

export function computeLeaveMindmapPatch(
  state: Pick<SidebarStateSlice, 'mindmapOpen' | 'pagePanelOpen' | 'mindmapSavedPagePanelOpen'>,
): Partial<SidebarStateSlice> {
  if (!state.mindmapOpen) return {};
  return {
    mindmapOpen: false,
    pagePanelOpen: state.mindmapSavedPagePanelOpen !== null
      ? state.mindmapSavedPagePanelOpen
      : state.pagePanelOpen,
    mindmapSavedPagePanelOpen: null,
  };
}
