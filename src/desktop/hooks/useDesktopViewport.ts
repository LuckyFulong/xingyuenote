import { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface DesktopViewportOptions {
  ready: boolean;
  replacing: boolean;
  currentPageId: string | null;
  hasDrawerPanels: boolean;
}

/**
 * Manages responsive narrow-screen drawer state, focus/inert accessibility attributes,
 * and visualViewport virtual keyboard inset syncing for the desktop shell.
 */
export function useDesktopViewport({
  ready,
  replacing,
  currentPageId,
  hasDrawerPanels,
}: DesktopViewportOptions) {
  const shellRef = useRef<HTMLDivElement>(null);
  const navigationDrawerRef = useRef<HTMLDivElement>(null);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia('(max-width: 680px)').matches);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 680px)');
    const update = () => setIsNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncViewport = () => {
      const keyboard = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      document.documentElement.style.setProperty('--vv-keyboard-inset', `${keyboard > 40 ? keyboard : 0}px`);
    };
    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
      document.documentElement.style.removeProperty('--vv-keyboard-inset');
    };
  }, []);

  useEffect(() => {
    if (!isNarrow || !hasDrawerPanels) setMobileNavigationOpen(false);
  }, [isNarrow, hasDrawerPanels]);

  useLayoutEffect(() => {
    if (navigationDrawerRef.current) {
      navigationDrawerRef.current.inert = ready && isNarrow && !mobileNavigationOpen;
    }
  }, [ready, isNarrow, mobileNavigationOpen]);

  useEffect(() => {
    if (!mobileNavigationOpen && isNarrow && document.activeElement?.closest('.navigation-drawer')) {
      navigationToggleRef.current?.focus();
    }
  }, [mobileNavigationOpen, isNarrow]);

  useEffect(() => {
    setMobileNavigationOpen(false);
  }, [currentPageId]);

  useEffect(() => {
    if (shellRef.current) shellRef.current.inert = replacing;
  }, [replacing, ready]);

  return {
    shellRef,
    navigationDrawerRef,
    navigationToggleRef,
    isNarrow,
    mobileNavigationOpen,
    setMobileNavigationOpen,
  };
}
