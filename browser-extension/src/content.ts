import type { ClipTargetContext, ExtractedClipDraft, WebClipMode } from './shared';
import { extractElementDraft, extractPageDraft } from './extractors/extractPage';

type RuntimeMessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void,
) => boolean | void;

declare global {
  interface Window {
    __xingyueClipperListener?: RuntimeMessageListener;
  }
}

type TargetContext = ClipTargetContext;

function overlayRoot(): Element {
  return document.fullscreenElement instanceof Element ? document.fullscreenElement : document.documentElement;
}

function showPageToast(message: string, isError = false): void {
  const existing = document.getElementById('xingyue-clipper-toast-host');
  existing?.remove();

  const host = document.createElement('div');
  host.id = 'xingyue-clipper-toast-host';
  const shadow = host.attachShadow({ mode: 'closed' });
  const box = document.createElement('div');
  box.textContent = message;
  box.setAttribute('role', isError ? 'alert' : 'status');
  box.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  box.setAttribute(
    'style',
    [
      'position:fixed',
      'top:18px',
      'right:18px',
      'z-index:2147483647',
      'padding:10px 14px',
      'border-radius:8px',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif',
      'font-size:13px',
      'font-weight:500',
      'color:#fff',
      `background:${isError ? '#c42b1c' : '#0067c0'}`,
      'box-shadow:0 8px 24px rgba(0,0,0,0.22)',
      'max-width:340px',
      'line-height:1.45',
    ].join(';'),
  );
  shadow.appendChild(box);
  document.documentElement.appendChild(host);
  window.setTimeout(() => host.remove(), 3400);
}

let activeOverlayCleanup: (() => void) | null = null;

function startElementPicker(ctx: TargetContext): void {
  activeOverlayCleanup?.();

  const host = document.createElement('div');
  host.id = 'xingyue-clipper-picker-host';
  const shadow = host.attachShadow({ mode: 'closed' });

  const highlight = document.createElement('div');
  highlight.setAttribute(
    'style',
    'position:fixed;pointer-events:none;border:2px solid #0067c0;background:rgba(0,103,192,0.12);border-radius:4px;z-index:2147483646;display:none;box-sizing:border-box;',
  );
  const banner = document.createElement('div');
  banner.textContent = '星月网页剪辑：点击高亮区块保存到笔记 · ↑ 扩大范围 · ↓ 缩小范围 · Esc 取消';
  banner.setAttribute(
    'style',
    'position:fixed;top:14px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:999px;background:#1f2328;color:#fff;font-size:12.5px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;z-index:2147483647;pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,0.28);',
  );
  shadow.append(highlight, banner);
  overlayRoot().appendChild(host);

  let currentEl: Element | null = null;
  const historyStack: Element[] = [];

  const updateHighlight = (el: Element | null) => {
    currentEl = el;
    if (!el) {
      highlight.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    highlight.style.display = 'block';
    highlight.style.left = `${r.left}px`;
    highlight.style.top = `${r.top}px`;
    highlight.style.width = `${r.width}px`;
    highlight.style.height = `${r.height}px`;
  };

  const refreshHighlight = () => {
    if (!currentEl) return;
    if (!currentEl.isConnected) {
      updateHighlight(null);
      return;
    }
    updateHighlight(currentEl);
  };

  const onMouseMove = (event: MouseEvent) => {
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target === host || target === document.documentElement || target === document.body) {
      return;
    }
    /*
     * ↑/↓ change currentEl without moving the pointer. Keep that chosen
     * ancestor while the pointer stays inside it; only a move to another
     * branch starts a fresh hover path.
     */
    if (historyStack.length > 0 && currentEl && (target === currentEl || currentEl.contains(target))) return;
    if (target === currentEl) return;
    historyStack.length = 0;
    updateHighlight(target);
  };

  const onFullscreenChange = () => {
    const root = overlayRoot();
    if (!root.contains(host)) root.appendChild(host);
    refreshHighlight();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cleanup();
      return;
    }
    if (event.key === 'ArrowUp' && currentEl?.parentElement && currentEl.parentElement !== document.documentElement) {
      event.preventDefault();
      historyStack.push(currentEl);
      updateHighlight(currentEl.parentElement);
    } else if (event.key === 'ArrowDown' && historyStack.length > 0) {
      event.preventDefault();
      updateHighlight(historyStack.pop() ?? null);
    }
  };

  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const picked = currentEl;
    cleanup();
    if (!picked || !picked.isConnected) return;
    const draft = extractElementDraft(picked, document, window.location.href);
    if (!draft.html.trim() && draft.imageUrls.length === 0) {
      showPageToast('所选区块没有可保存的可见内容，请按 ↑ 扩大范围后再选', true);
      return;
    }
    showPageToast('正在提取并保存选中区块…');
    void chrome.runtime
      .sendMessage<{ ok: boolean; error?: string; missingAssetCount?: number }>({
        type: 'SAVE_DRAFT_CLIP',
        draft,
        ctx,
      })
      .then((res) => {
        if (res?.ok) {
          const missing = res.missingAssetCount ?? 0;
          showPageToast(
            missing > 0
              ? `已保存选中区块，但有 ${missing} 张图片未能保存为本地图片`
              : '已将选中网页区块保存到星月笔记',
            missing > 0,
          );
        }
        else showPageToast(res?.error || '保存失败', true);
      })
      .catch((err) => {
        showPageToast(err instanceof Error ? err.message : '保存失败', true);
      });
  };

  const cleanup = () => {
    window.removeEventListener('mousemove', onMouseMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('scroll', refreshHighlight, true);
    window.removeEventListener('resize', refreshHighlight);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    host.remove();
    if (activeOverlayCleanup === cleanup) activeOverlayCleanup = null;
  };

  activeOverlayCleanup = cleanup;
  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('scroll', refreshHighlight, true);
  window.addEventListener('resize', refreshHighlight);
  document.addEventListener('fullscreenchange', onFullscreenChange);
}

async function cropDataUrl(dataUrl: string, rect: { left: number; top: number; width: number; height: number }): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('无法解码网页截图'));
    img.src = dataUrl;
  });
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  const dpr = img.naturalWidth / Math.max(1, viewportWidth);
  const sx = Math.max(0, Math.round(rect.left * dpr));
  const sy = Math.max(0, Math.round(rect.top * dpr));
  const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.round(rect.width * dpr)));
  const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.round(rect.height * dpr)));
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建截图画布');
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  const png = canvas.toDataURL('image/png');
  const MAX_DATA_URL_CHARS = 11_000_000;
  if (png.length <= MAX_DATA_URL_CHARS) return png;

  let current = canvas;
  let width = sw;
  let height = sh;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    width = Math.max(1, Math.floor(width * 0.8));
    height = Math.max(1, Math.floor(height * 0.8));
    const scaled = document.createElement('canvas');
    scaled.width = width;
    scaled.height = height;
    const sctx = scaled.getContext('2d');
    if (!sctx) break;
    sctx.drawImage(current, 0, 0, width, height);
    const jpeg = scaled.toDataURL('image/jpeg', 0.9);
    if (jpeg.length <= MAX_DATA_URL_CHARS) return jpeg;
    current = scaled;
  }
  return current.toDataURL('image/jpeg', 0.72);
}

function startRegionScreenshot(ctx: TargetContext): void {
  activeOverlayCleanup?.();

  const host = document.createElement('div');
  host.id = 'xingyue-clipper-region-host';
  const shadow = host.attachShadow({ mode: 'closed' });

  const backdrop = document.createElement('div');
  backdrop.setAttribute(
    'style',
    'position:fixed;inset:0;background:rgba(0,0,0,0.28);cursor:crosshair;z-index:2147483646;user-select:none;',
  );
  const selectionBox = document.createElement('div');
  selectionBox.setAttribute(
    'style',
    'position:fixed;border:2px solid #0078d4;background:rgba(0,120,212,0.14);display:none;pointer-events:none;box-sizing:border-box;z-index:2147483647;',
  );
  const tip = document.createElement('div');
  tip.textContent = '星月网页剪辑：按住左键拖拽框选截图区域 · Esc 取消';
  tip.setAttribute(
    'style',
    'position:fixed;top:14px;left:50%;transform:translateX(-50%);padding:8px 14px;border-radius:999px;background:#1f2328;color:#fff;font-size:12.5px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;pointer-events:none;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,0.28);',
  );
  shadow.append(backdrop, selectionBox, tip);
  overlayRoot().appendChild(host);

  let dragging = false;
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let box = { left: 0, top: 0, width: 0, height: 0 };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    activePointerId = event.pointerId;
    backdrop.setPointerCapture?.(event.pointerId);
    startX = Math.min(Math.max(0, event.clientX), Math.max(0, window.innerWidth));
    startY = Math.min(Math.max(0, event.clientY), Math.max(0, window.innerHeight));
    box = { left: startX, top: startY, width: 0, height: 0 };
    selectionBox.style.display = 'block';
    selectionBox.style.left = `${startX}px`;
    selectionBox.style.top = `${startY}px`;
    selectionBox.style.width = '0px';
    selectionBox.style.height = '0px';
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!dragging) return;
    const pointerX = Math.min(Math.max(0, event.clientX), Math.max(0, window.innerWidth));
    const pointerY = Math.min(Math.max(0, event.clientY), Math.max(0, window.innerHeight));
    const x1 = Math.min(startX, pointerX);
    const y1 = Math.min(startY, pointerY);
    const x2 = Math.max(startX, pointerX);
    const y2 = Math.max(startY, pointerY);
    box = { left: x1, top: y1, width: x2 - x1, height: y2 - y1 };
    selectionBox.style.left = `${box.left}px`;
    selectionBox.style.top = `${box.top}px`;
    selectionBox.style.width = `${box.width}px`;
    selectionBox.style.height = `${box.height}px`;
  };

  const onPointerUp = async (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    if (activePointerId !== null) {
      try { backdrop.releasePointerCapture?.(activePointerId); } catch { /* pointer already released */ }
      activePointerId = null;
    }
    if (event.type === 'pointercancel') {
      cleanup();
      showPageToast('框选已取消', true);
      return;
    }
    const capturedBox = { ...box };
    cleanup();
    if (capturedBox.width < 12 || capturedBox.height < 12) {
      showPageToast('框选区域过小，已取消截图', true);
      return;
    }
    await new Promise((r) => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
    try {
      const cap = await chrome.runtime.sendMessage<{ ok: boolean; dataUrl?: string; error?: string }>({
        type: 'CAPTURE_VISIBLE_TAB',
      });
      if (!cap?.ok || !cap.dataUrl) {
        showPageToast(cap?.error || '获取页面截图失败', true);
        return;
      }
      const cropped = await cropDataUrl(cap.dataUrl, capturedBox);
      showPageToast('正在保存区域截图到星月笔记…');
      const res = await chrome.runtime.sendMessage<{ ok: boolean; error?: string; message?: string }>({
        type: 'SAVE_REGION_CLIP',
        url: window.location.href,
        title: document.title || window.location.hostname,
        screenshotDataUrl: cropped,
        ctx,
      });
      if (res?.ok) showPageToast('区域截图已保存到星月笔记');
      else showPageToast(res?.error || '保存截图失败', true);
    } catch (err) {
      showPageToast(err instanceof Error ? err.message : '区域截图失败', true);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cleanup();
    }
  };

  const onFullscreenChange = () => {
    const root = overlayRoot();
    if (!root.contains(host)) root.appendChild(host);
  };

  const cleanup = () => {
    backdrop.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    host.remove();
    if (activeOverlayCleanup === cleanup) activeOverlayCleanup = null;
  };

  activeOverlayCleanup = cleanup;
  backdrop.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('fullscreenchange', onFullscreenChange);
}

const FULLPAGE_MAX_SCREENS = 20;
const FULLPAGE_MIN_CAPTURE_INTERVAL_MS = 560;
const FULLPAGE_MAX_SINGLE_PNG_DATAURL_CHARS = 18_000_000;

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法解码网页截图'));
    img.src = dataUrl;
  });
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function waitFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count;
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) resolve();
      else window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  });
}

function computeFrameFingerprint(img: HTMLImageElement): string {
  const w = 32;
  const h = 32;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx2d = c.getContext('2d');
  if (!ctx2d) return '';
  ctx2d.drawImage(img, 0, 0, w, h);
  const data = ctx2d.getImageData(0, 0, w, h).data;
  let out = '';
  for (let i = 0; i < data.length; i += 16) {
    out += ((data[i] >> 4) ^ (data[i + 1] >> 4) ^ (data[i + 2] >> 4)).toString(16);
  }
  return out;
}

interface CapturedViewportFrame {
  img: HTMLImageElement;
  rawDataUrl: string;
  cropTopCss: number;
  visibleHeightCss: number;
  viewportWidthCss: number;
  viewportHeightCss: number;
}

function buildFullPageScreenPages(
  frames: CapturedViewportFrame[],
  title: string,
): Array<{ dataUrl: string; alt: string; mime: string }> {
  if (frames.length === 0) return [];
  const total = frames.length;

  return frames.map((frame, idx) => {
    const alt = total > 1 ? `${title}（第 ${idx + 1}/${total} 页）` : title;
    const needsCrop = frame.cropTopCss > 0 || Math.abs(frame.visibleHeightCss - frame.viewportHeightCss) > 1;
    if (
      !needsCrop
      && frame.rawDataUrl.startsWith('data:image/png')
      && frame.rawDataUrl.length <= FULLPAGE_MAX_SINGLE_PNG_DATAURL_CHARS
    ) {
      return { dataUrl: frame.rawDataUrl, alt, mime: 'image/png' };
    }

    const scaleY = frame.img.naturalHeight / Math.max(1, frame.viewportHeightCss);
    const outW = Math.max(1, frame.img.naturalWidth);
    const sy = Math.max(0, Math.round(frame.cropTopCss * scaleY));
    const sh = Math.max(1, Math.min(frame.img.naturalHeight - sy, Math.round(frame.visibleHeightCss * scaleY)));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = sh;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) throw new Error('无法创建分页截图画布');
    ctx2d.imageSmoothingEnabled = false;
    ctx2d.drawImage(frame.img, 0, sy, outW, sh, 0, 0, outW, sh);

    let mime = 'image/png';
    let dataUrl = canvas.toDataURL('image/png');
    if (dataUrl.length > FULLPAGE_MAX_SINGLE_PNG_DATAURL_CHARS) {
      mime = 'image/webp';
      dataUrl = canvas.toDataURL('image/webp', 0.96);
    }
    return { dataUrl, alt, mime };
  });
}

function startFullPageScreenshot(ctx: TargetContext): void {
  activeOverlayCleanup?.();

  const host = document.createElement('div');
  host.id = 'xingyue-clipper-fullpage-host';
  const shadow = host.attachShadow({ mode: 'closed' });
  const bar = document.createElement('div');
  bar.setAttribute(
    'style',
    'position:fixed;top:14px;left:50%;transform:translateX(-50%);display:inline-flex;align-items:center;gap:10px;padding:8px 14px;border-radius:999px;background:#1f2328;color:#fff;font-size:12.5px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,0.28);',
  );
  const label = document.createElement('span');
  label.textContent = '正在准备整页截图…';
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.textContent = '取消';
  stopBtn.setAttribute(
    'style',
    'border:1px solid rgba(255,255,255,0.28);background:rgba(255,255,255,0.12);color:#fff;border-radius:999px;padding:2px 10px;font-size:12px;cursor:pointer;',
  );
  bar.append(label, stopBtn);
  shadow.appendChild(bar);
  overlayRoot().appendChild(host);

  let cancelled = false;
  const hiddenFixed: Array<{ el: HTMLElement; visibility: string; priority: string }> = [];
  const origScrollX = window.scrollX;
  const origScrollY = window.scrollY;
  const origScrollBehavior = document.documentElement.style.scrollBehavior;
  const origBodyScrollBehavior = document.body?.style.scrollBehavior ?? '';

  const restoreFixedElements = () => {
    for (const item of hiddenFixed) {
      if (item.visibility) item.el.style.setProperty('visibility', item.visibility, item.priority);
      else item.el.style.removeProperty('visibility');
    }
    hiddenFixed.length = 0;
  };

  const hideFixedAndStickyElements = () => {
    if (hiddenFixed.length > 0) return;
    const all = document.documentElement.querySelectorAll<HTMLElement>('*');
    for (let i = 0; i < all.length; i += 1) {
      const el = all[i];
      if (el === host || el.contains(host)) continue;
      const style = window.getComputedStyle(el);
      if ((style.position === 'fixed' || style.position === 'sticky') && style.visibility !== 'hidden' && style.display !== 'none') {
        hiddenFixed.push({
          el,
          visibility: el.style.getPropertyValue('visibility'),
          priority: el.style.getPropertyPriority('visibility'),
        });
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelled = true;
      cleanup();
      showPageToast('已取消整页截图', true);
    }
  };

  const cleanup = () => {
    cancelled = true;
    window.removeEventListener('keydown', onKeyDown, true);
    restoreFixedElements();
    document.documentElement.style.scrollBehavior = origScrollBehavior;
    if (document.body) document.body.style.scrollBehavior = origBodyScrollBehavior;
    window.scrollTo(origScrollX, origScrollY);
    host.remove();
    if (activeOverlayCleanup === cleanup) activeOverlayCleanup = null;
  };

  stopBtn.addEventListener('click', () => {
    cleanup();
    showPageToast('已取消整页截图', true);
  });

  activeOverlayCleanup = cleanup;
  window.addEventListener('keydown', onKeyDown, true);

  void (async () => {
    let useCdp = false;
    const endCdp = () => {
      if (!useCdp) return;
      useCdp = false;
      void chrome.runtime.sendMessage({ type: 'CDP_FULLPAGE_END' }).catch(() => {});
    };

    try {
      const title = document.title || window.location.hostname;
      document.documentElement.style.scrollBehavior = 'auto';
      if (document.body) document.body.style.scrollBehavior = 'auto';

      const cdpInit = await chrome.runtime.sendMessage<{ ok: boolean }>({
        type: 'CDP_FULLPAGE_BEGIN',
      }).catch(() => ({ ok: false }));
      useCdp = Boolean(cdpInit?.ok);

      const viewportW = Math.max(1, window.innerWidth);
      const viewportH = Math.max(1, window.innerHeight);
      const initialTotalH = Math.max(
        document.documentElement.scrollHeight,
        document.body?.scrollHeight ?? 0,
        viewportH,
      );
      const cappedH = Math.min(initialTotalH, viewportH * FULLPAGE_MAX_SCREENS);
      const truncated = initialTotalH > cappedH;

      const targetYs: number[] = [];
      for (let y = 0; y < cappedH; y += viewportH) {
        const clampedY = Math.min(y, Math.max(0, cappedH - viewportH));
        if (targetYs.length === 0 || clampedY > targetYs[targetYs.length - 1]) {
          targetYs.push(clampedY);
        }
        if (clampedY + viewportH >= cappedH) break;
      }
      if (targetYs.length === 0) targetYs.push(0);

      const frames: CapturedViewportFrame[] = [];
      let lastCaptureAt = 0;
      let coveredBottom = 0;
      let prevActualY = -1;
      let prevFingerprint = '';

      for (let idx = 0; idx < targetYs.length; idx += 1) {
        if (cancelled) {
          endCdp();
          return;
        }
        label.textContent = `正在分页截取整页（第 ${idx + 1} / ${targetYs.length} 页）…`;
        if (idx === 1) hideFixedAndStickyElements();

        const targetY = targetYs[idx];
        window.scrollTo(0, targetY);
        await sleepMs(150);
        await waitFrames(2);
        if (cancelled) {
          endCdp();
          return;
        }

        const actualY = Math.round(window.scrollY);
        if (idx > 0 && actualY <= prevActualY + 1) {
          break;
        }

        if (!useCdp) {
          const elapsed = Date.now() - lastCaptureAt;
          if (lastCaptureAt > 0 && elapsed < FULLPAGE_MIN_CAPTURE_INTERVAL_MS) {
            await sleepMs(FULLPAGE_MIN_CAPTURE_INTERVAL_MS - elapsed);
          }
        }
        if (cancelled) {
          endCdp();
          return;
        }

        host.style.visibility = 'hidden';
        await waitFrames(2);
        lastCaptureAt = Date.now();
        let cap: { ok: boolean; dataUrl?: string; error?: string } | undefined;
        if (useCdp) {
          cap = await chrome.runtime.sendMessage<{ ok: boolean; dataUrl?: string; error?: string }>({
            type: 'CDP_FULLPAGE_FRAME',
          }).catch(() => ({ ok: false, error: 'CDP 帧截取失败' }));
          if (!cap?.ok || !cap.dataUrl) {
            endCdp();
            cap = await chrome.runtime.sendMessage<{ ok: boolean; dataUrl?: string; error?: string }>({
              type: 'CAPTURE_VISIBLE_TAB',
            });
          }
        } else {
          cap = await chrome.runtime.sendMessage<{ ok: boolean; dataUrl?: string; error?: string }>({
            type: 'CAPTURE_VISIBLE_TAB',
          });
        }
        host.style.visibility = 'visible';
        if (cancelled) {
          endCdp();
          return;
        }

        if (!cap?.ok || !cap.dataUrl) {
          endCdp();
          cleanup();
          showPageToast(cap?.error || '获取页面截图失败', true);
          return;
        }

        const img = await loadImageElement(cap.dataUrl);
        const fp = computeFrameFingerprint(img);
        if (idx > 0 && fp && fp === prevFingerprint) {
          break;
        }
        prevFingerprint = fp;
        prevActualY = actualY;

        if (idx === 0) {
          frames.push({
            img,
            rawDataUrl: cap.dataUrl,
            cropTopCss: 0,
            visibleHeightCss: viewportH,
            viewportWidthCss: viewportW,
            viewportHeightCss: viewportH,
          });
          coveredBottom = actualY + viewportH;
        } else {
          const overlap = Math.max(0, coveredBottom - actualY);
          const visibleHeightCss = Math.max(0, viewportH - overlap);
          if (visibleHeightCss > 4) {
            frames.push({
              img,
              rawDataUrl: cap.dataUrl,
              cropTopCss: overlap,
              visibleHeightCss,
              viewportWidthCss: viewportW,
              viewportHeightCss: viewportH,
            });
            coveredBottom = actualY + viewportH;
          }
        }
      }

      endCdp();
      if (cancelled) return;
      label.textContent = '正在整理高清分页截图…';
      const slices = buildFullPageScreenPages(frames, title);

      // Clean up page overlay and restore scroll/fixed elements before network post
      window.removeEventListener('keydown', onKeyDown, true);
      restoreFixedElements();
      document.documentElement.style.scrollBehavior = origScrollBehavior;
      if (document.body) document.body.style.scrollBehavior = origBodyScrollBehavior;
      window.scrollTo(origScrollX, origScrollY);
      host.remove();
      if (activeOverlayCleanup === cleanup) activeOverlayCleanup = null;

      showPageToast(slices.length > 1 ? `正在保存整页截图（共 ${slices.length} 页高清截图）到星月笔记…` : '正在保存整页截图到星月笔记…');
      const res = await chrome.runtime.sendMessage<{ ok: boolean; error?: string; assetCount?: number }>({
        type: 'SAVE_FULLPAGE_CLIP',
        url: window.location.href,
        title,
        slices,
        ctx,
      });
      if (res?.ok) {
        const truncTip = truncated ? `（页面较长，已截取前 ${FULLPAGE_MAX_SCREENS} 页）` : '';
        const segTip = slices.length > 1 ? `（共 ${slices.length} 页高清截图）` : '';
        showPageToast(`整页截图已保存到星月笔记${segTip}${truncTip}`);
      } else {
        showPageToast(res?.error || '保存整页截图失败', true);
      }
    } catch (err) {
      cleanup();
      showPageToast(err instanceof Error ? err.message : '整页截图失败', true);
    }
  })();
}

const previousListener = window.__xingyueClipperListener;
if (previousListener) {
  try { chrome.runtime.onMessage.removeListener(previousListener); } catch { /* old extension context */ }
}

const contentMessageListener: RuntimeMessageListener = (rawMessage, _sender, sendResponse) => {
    const msg = rawMessage as {
      type?: string;
      mode?: WebClipMode;
      ctx?: TargetContext;
      text?: string;
      isError?: boolean;
    };
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'EXTRACT') {
      const draft: ExtractedClipDraft = extractPageDraft(
        document,
        window.location.href,
        msg.mode ?? 'article',
        window,
      );
      sendResponse({ ok: true, draft });
      return false;
    }

    if (msg.type === 'START_PICKER') {
      startElementPicker(msg.ctx ?? {});
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'START_REGION') {
      startRegionScreenshot(msg.ctx ?? {});
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'START_FULLPAGE') {
      startFullPageScreenshot(msg.ctx ?? {});
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'SHOW_TOAST' && msg.text) {
      showPageToast(msg.text, Boolean(msg.isError));
      sendResponse({ ok: true });
      return false;
    }

    return false;
};

window.__xingyueClipperListener = contentMessageListener;
chrome.runtime.onMessage.addListener(contentMessageListener);
