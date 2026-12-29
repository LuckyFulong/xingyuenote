import {
  clipPayloadToMarkdown,
  createClipId,
  draftFingerprint,
  isBookmarkableUrl,
  isRestrictedTabUrl,
  WEB_CLIP_DEFAULT_SECTION,
  WEB_CLIP_SECTION_NAME,
  type ClipTargetContext,
  type ClipperCatalog,
  type ClipperPreferences,
  type ExtractedClipDraft,
  type WebClipMode,
  type WebClipPayload,
} from './shared';

interface StatusResponse {
  connected: boolean;
  port?: number;
  catalog?: ClipperCatalog;
  prefs?: ClipperPreferences;
  error?: string;
}

interface SaveResponse {
  ok: boolean;
  error?: string;
  locked?: boolean;
  retryable?: boolean;
  desktopState?: 'offline' | 'starting' | 'demo' | 'ready';
  pageId?: string;
  assetCount?: number;
  missingAssetCount?: number;
}

interface SavedDraftRecord {
  signature: string;
  clipId: string;
  saved: boolean;
  pageId?: string;
  savedAt?: number;
}

interface OfflineClipItem {
  id: string;
  draft: ExtractedClipDraft;
  ctx: ClipTargetContext;
  createdAt: number;
}

const OFFLINE_QUEUE_KEY = 'xingyue_offline_clip_queue_v1';
const MAX_OFFLINE_QUEUE_ITEMS = 30;

type ConnectionState = 'checking' | 'offline' | 'starting' | 'demo' | 'ready';
type ResultTone = 'ok' | 'err' | 'warn';

const statusPill = document.getElementById('status-pill') as HTMLSpanElement;
const openAppBtn = document.getElementById('btn-open-app') as HTMLButtonElement;
const recheckBtn = document.getElementById('btn-recheck') as HTMLButtonElement;
const warningBanner = document.getElementById('warning-banner') as HTMLDivElement;
const adapterBadge = document.getElementById('adapter-badge') as HTMLSpanElement;
const imageCountEl = document.getElementById('image-count') as HTMLSpanElement;
const previewSnippet = document.getElementById('preview-snippet') as HTMLDivElement;
const titleInput = document.getElementById('input-title') as HTMLInputElement;
const tagsInput = document.getElementById('input-tags') as HTMLInputElement;
const notebookSelect = document.getElementById('select-notebook') as HTMLSelectElement;
const sectionSelect = document.getElementById('select-section') as HTMLSelectElement;
const appendCheck = document.getElementById('check-append') as HTMLInputElement;
const appendLabel = document.getElementById('append-label') as HTMLSpanElement;
const resultBanner = document.getElementById('result-banner') as HTMLDivElement;
const offlineQueueBar = document.getElementById('offline-queue-bar') as HTMLElement;
const offlineQueueText = document.getElementById('offline-queue-text') as HTMLSpanElement;
const flushQueueBtn = document.getElementById('btn-flush-queue') as HTMLButtonElement;
const clearQueueBtn = document.getElementById('btn-clear-queue') as HTMLButtonElement;
const queueOfflineBtn = document.getElementById('btn-queue-offline') as HTMLButtonElement;
const saveBtn = document.getElementById('btn-save') as HTMLButtonElement;
const exportMdBtn = document.getElementById('btn-export-md') as HTMLButtonElement;
const pickerBtn = document.getElementById('btn-picker') as HTMLButtonElement;
const regionBtn = document.getElementById('btn-region') as HTMLButtonElement;
const fullpageBtn = document.getElementById('btn-fullpage') as HTMLButtonElement;
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn[data-mode]'));

let activeTab: chrome.tabs.Tab | null = null;
let currentMode: WebClipMode = 'article';
let currentDraft: ExtractedClipDraft | null = null;
let currentCatalog: ClipperCatalog | null = null;
let prefs: ClipperPreferences = {};
let currentPort: number | undefined;
let connectionState: ConnectionState = 'checking';
let saveInProgress = false;
let extracting = false;
let extractionSeq = 0;
let statusCheckInFlight = false;
let errorText = '';
let pageSaveBlocked = false;
let pickerCapability = true;
let regionCapability = true;
let lastDraftRecord: SavedDraftRecord | null = null;
let offlineQueue: OfflineClipItem[] = [];
let flushInProgress = false;

function renderOfflineQueue(): void {
  const count = offlineQueue.length;
  offlineQueueBar.hidden = count === 0;
  if (count === 0) return;
  offlineQueueText.textContent = flushInProgress
    ? `正在发送离线剪辑（剩余 ${count} 条）…`
    : `离线待发：${count} 条`;
  flushQueueBtn.disabled = flushInProgress || saveInProgress || connectionState !== 'ready';
  clearQueueBtn.disabled = flushInProgress || saveInProgress;
}

async function loadOfflineQueue(): Promise<void> {
  try {
    const data = await chrome.storage.local.get(OFFLINE_QUEUE_KEY);
    const items = data[OFFLINE_QUEUE_KEY];
    offlineQueue = Array.isArray(items)
      ? items.filter((item): item is OfflineClipItem => Boolean(item && typeof item.id === 'string' && item.draft && item.ctx))
      : [];
  } catch {
    offlineQueue = [];
  }
  renderOfflineQueue();
}

async function saveOfflineQueue(): Promise<void> {
  try {
    await chrome.storage.local.set({ [OFFLINE_QUEUE_KEY]: offlineQueue });
  } catch {
    /* Storage quota or transient error; UI will reflect current in-memory queue. */
  }
  renderOfflineQueue();
}

function showWarning(text: string | null): void {
  if (!text) {
    warningBanner.hidden = true;
    warningBanner.textContent = '';
    return;
  }
  warningBanner.hidden = false;
  warningBanner.textContent = text;
}

function showResult(text: string, tone: ResultTone): void {
  resultBanner.hidden = false;
  resultBanner.textContent = text;
  resultBanner.className = `result-banner is-${tone}`;
}

function hideResult(): void {
  resultBanner.hidden = true;
  resultBanner.textContent = '';
}

function parseTags(): string[] {
  return tagsInput.value
    .split(/[\s,，、;；]+/)
    .map((t) => t.trim().replace(/^#/, ''))
    .filter(Boolean)
    .slice(0, 20);
}

function currentContext(): ClipTargetContext {
  const secVal = sectionSelect.value;
  return {
    targetNotebookId: notebookSelect.value || undefined,
    targetSectionId: secVal || WEB_CLIP_DEFAULT_SECTION,
    targetPageId: currentCatalog?.currentPageId ?? undefined,
    appendToCurrentPage: appendCheck.checked,
    tags: parseTags(),
  };
}

function currentDraftSignature(): string {
  if (!currentDraft) return '';
  const title = titleInput.value.trim() || currentDraft.title;
  return draftFingerprint(currentDraft, title, parseTags(), currentContext());
}

function saveTargetPrefs(customSectionPinned?: boolean): void {
  if (typeof customSectionPinned === 'boolean') {
    prefs = { ...prefs, customSectionPinned };
  }
  void chrome.runtime.sendMessage({
    type: 'SAVE_PREFS',
    prefs: {
      targetNotebookId: notebookSelect.value || undefined,
      targetSectionId: sectionSelect.value || WEB_CLIP_DEFAULT_SECTION,
      customSectionPinned: Boolean(prefs.customSectionPinned),
      appendToCurrentPage: appendCheck.checked,
      defaultMode: currentMode,
    },
  }).catch(() => {});
}

function draftIsSavable(): boolean {
  if (!currentDraft || pageSaveBlocked) return false;
  return !(currentDraft.mode === 'selection' && currentDraft.hasSelection === false);
}

function isCurrentDraftSaved(): boolean {
  if (!lastDraftRecord?.saved || !currentDraft) return false;
  return lastDraftRecord.signature === currentDraftSignature();
}

function syncModeButtons(): void {
  for (const btn of modeButtons) {
    const active = btn.dataset.mode === currentMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.disabled = saveInProgress;
  }
}

function renderConnectionPill(): void {
  const labels: Record<ConnectionState, string> = {
    checking: '检测桌面端…',
    offline: '未检测到桌面端',
    starting: '星月笔记启动中…',
    demo: '演示模式不可保存',
    ready: `已连接桌面端${currentPort ? ` :${currentPort}` : ''}`,
  };
  statusPill.textContent = labels[connectionState];
  statusPill.className = `status-pill is-${connectionState}`;
  openAppBtn.hidden = connectionState === 'checking' || connectionState === 'offline';
}

function syncActionAvailability(): void {
  syncModeButtons();
  titleInput.disabled = saveInProgress;
  tagsInput.disabled = saveInProgress;
  exportMdBtn.disabled = saveInProgress;
  notebookSelect.disabled = saveInProgress || !currentCatalog?.notebooks.length;
  sectionSelect.disabled = saveInProgress || !currentCatalog?.notebooks.length;
  appendCheck.disabled = saveInProgress || connectionState !== 'ready' || !currentCatalog?.currentPageId;
  const actionsBlocked = saveInProgress || connectionState !== 'ready';
  pickerBtn.disabled = actionsBlocked || !pickerCapability;
  regionBtn.disabled = actionsBlocked || !regionCapability;
  fullpageBtn.disabled = actionsBlocked || !regionCapability;
}

function updateSaveButtonState(): void {
  syncActionAvailability();
  const canQueueOffline =
    (connectionState === 'offline' || connectionState === 'starting') &&
    Boolean(currentDraft && draftIsSavable());
  queueOfflineBtn.hidden = !canQueueOffline;
  queueOfflineBtn.disabled = !canQueueOffline || saveInProgress || extracting || flushInProgress;
  renderOfflineQueue();
  if (saveInProgress) {
    saveBtn.disabled = true;
    saveBtn.textContent = '正在保存到星月笔记…';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (extracting) {
    saveBtn.disabled = true;
    saveBtn.textContent = '正在解析当前网页…';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (connectionState === 'checking') {
    saveBtn.disabled = true;
    saveBtn.textContent = '正在检测桌面端…';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (connectionState === 'offline') {
    saveBtn.disabled = true;
    saveBtn.textContent = '请先启动星月笔记';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (connectionState === 'starting') {
    saveBtn.disabled = true;
    saveBtn.textContent = '星月笔记启动中…';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (connectionState === 'demo') {
    saveBtn.disabled = true;
    saveBtn.textContent = '演示模式不可保存';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (!currentDraft) {
    saveBtn.disabled = true;
    saveBtn.textContent = '正在解析当前网页…';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (!draftIsSavable()) {
    saveBtn.disabled = true;
    saveBtn.textContent = currentDraft.mode === 'selection' ? '未选中内容' : '当前页面不可保存';
    saveBtn.classList.remove('is-saved');
    return;
  }
  if (isCurrentDraftSaved()) {
    saveBtn.disabled = true;
    saveBtn.textContent = '✓ 已保存';
    saveBtn.classList.add('is-saved');
    return;
  }
  saveBtn.disabled = false;
  saveBtn.classList.remove('is-saved');
  saveBtn.textContent = errorText ? '重试保存' : '保存到星月笔记';
}

function populateSections(notebookId: string, preferredSectionId?: string): void {
  sectionSelect.innerHTML = '';
  const sections = (currentCatalog?.sections ?? []).filter((s) => s.notebookId === notebookId);
  const webClipSec =
    sections.find((s) => s.name.trim() === WEB_CLIP_SECTION_NAME && !s.locked)
    ?? sections.find((s) => s.name.trim() === WEB_CLIP_SECTION_NAME);
  if (!webClipSec) {
    const autoOpt = document.createElement('option');
    autoOpt.value = WEB_CLIP_DEFAULT_SECTION;
    autoOpt.textContent = `${WEB_CLIP_SECTION_NAME}（自动新建）`;
    sectionSelect.appendChild(autoOpt);
  }
  for (const sec of sections) {
    const opt = document.createElement('option');
    opt.value = sec.id;
    opt.textContent = sec.locked ? `🔒 ${sec.name}（已锁定）` : sec.name;
    sectionSelect.appendChild(opt);
  }
  const defaultWebClipValue = webClipSec?.id ?? WEB_CLIP_DEFAULT_SECTION;
  const explicitChoice =
    prefs.customSectionPinned === true && preferredSectionId && preferredSectionId !== WEB_CLIP_DEFAULT_SECTION
      ? sections.find((s) => s.id === preferredSectionId)?.id
      : undefined;
  sectionSelect.value = explicitChoice ?? defaultWebClipValue;
}

function populateCatalog(catalog: ClipperCatalog | undefined): void {
  currentCatalog = catalog ?? null;
  notebookSelect.innerHTML = '';
  sectionSelect.innerHTML = '';

  if (!catalog || catalog.notebooks.length === 0) {
    const nbOpt = document.createElement('option');
    nbOpt.value = prefs.targetNotebookId ?? '';
    nbOpt.textContent = connectionState === 'ready' ? '当前笔记本' : '未检测到桌面端';
    notebookSelect.appendChild(nbOpt);

    const secOpt = document.createElement('option');
    secOpt.value = prefs.targetSectionId ?? '';
    secOpt.textContent = connectionState === 'ready' ? '当前分节' : '未检测到桌面端';
    sectionSelect.appendChild(secOpt);

    appendCheck.checked = Boolean(prefs.appendToCurrentPage);
    appendLabel.textContent = '追加到当前打开页面';
    return;
  }

  for (const nb of catalog.notebooks) {
    const opt = document.createElement('option');
    opt.value = nb.id;
    opt.textContent = nb.name;
    notebookSelect.appendChild(opt);
  }

  const chosenNb =
    catalog.notebooks.find((n) => n.id === prefs.targetNotebookId)?.id ??
    catalog.notebooks.find((n) => n.id === catalog.currentNotebookId)?.id ??
    catalog.notebooks[0].id;
  notebookSelect.value = chosenNb;
  populateSections(chosenNb, prefs.targetSectionId);

  appendCheck.checked = Boolean(prefs.appendToCurrentPage);
  appendLabel.textContent = catalog.currentPageTitle
    ? `追加到当前页面「${catalog.currentPageTitle.slice(0, 18)}」`
    : '追加到当前打开页面';
}

function renderDraft(draft: ExtractedClipDraft): void {
  currentDraft = draft;
  if (!titleInput.dataset.dirty) {
    titleInput.value = draft.title;
  }
  adapterBadge.textContent = draft.adapterName ?? (draft.mode === 'bookmark' ? '网页书签' : '通用提取');
  imageCountEl.textContent = draft.imageUrls.length > 0 ? `检测到 ${draft.imageUrls.length} 张图片` : '纯文本 / 无外链图';
  previewSnippet.textContent = draft.excerpt || '（无正文摘要，将保存页面链接与元数据）';
  showWarning(draft.warning ?? null);
  updateSaveButtonState();
}

function setConnectionState(next: ConnectionState): void {
  connectionState = next;
  renderConnectionPill();
  updateSaveButtonState();
}

function applyStatus(status: StatusResponse): void {
  currentPort = status.port;
  prefs = status.prefs ?? {};
  const next: ConnectionState = !status.connected
    ? 'offline'
    : status.catalog?.demoMode
      ? 'demo'
      : status.catalog?.ready
        ? 'ready'
        : 'starting';
  connectionState = next;
  populateCatalog(status.catalog);
  renderConnectionPill();
  updateSaveButtonState();
}

async function recheckConnection(showChecking = true): Promise<void> {
  if (statusCheckInFlight) return;
  statusCheckInFlight = true;
  if (showChecking) setConnectionState('checking');
  try {
    const status = await chrome.runtime.sendMessage<StatusResponse>({ type: 'GET_STATUS' });
    if (!status || typeof status.connected !== 'boolean') throw new Error('桌面端状态无效');
    applyStatus(status);
  } catch {
    currentCatalog = null;
    prefs = {};
    setConnectionState('offline');
    populateCatalog(undefined);
  } finally {
    statusCheckInFlight = false;
    updateSaveButtonState();
  }
}

async function loadDraftRecord(): Promise<void> {
  lastDraftRecord = null;
  if (!activeTab?.id) return;
  try {
    const key = `xingyue_saved_draft:${activeTab.id}`;
    const data = await chrome.storage.session.get(key);
    const record = data[key] as SavedDraftRecord | undefined;
    if (record && typeof record.signature === 'string' && typeof record.clipId === 'string') {
      lastDraftRecord = record;
    }
  } catch {
    /* Saved-state recovery is a convenience; the save guard still works in this popup. */
  }
}

function persistDraftRecord(): void {
  if (!activeTab?.id || !lastDraftRecord) return;
  const key = `xingyue_saved_draft:${activeTab.id}`;
  void chrome.storage.session.set({ [key]: lastDraftRecord }).catch(() => {});
}

function startSaveAttempt(signature: string): string {
  if (lastDraftRecord?.signature === signature && lastDraftRecord.clipId) {
    return lastDraftRecord.clipId;
  }
  const clipId = createClipId();
  lastDraftRecord = { signature, clipId, saved: false };
  persistDraftRecord();
  return clipId;
}

function markDraftEdited(): void {
  errorText = '';
  hideResult();
  updateSaveButtonState();
}

async function extractMode(mode: WebClipMode, persistMode = true): Promise<void> {
  if (saveInProgress) return;
  const previousMode = currentMode;
  currentMode = mode;
  if (previousMode !== mode) delete titleInput.dataset.dirty;
  syncModeButtons();
  if (persistMode) saveTargetPrefs();
  errorText = '';
  hideResult();
  showWarning(null);

  const requestSeq = ++extractionSeq;
  extracting = true;
  updateSaveButtonState();
  const currentRequest = () => requestSeq === extractionSeq;
  const tabUrl = activeTab?.url ?? '';
  const restrictedReason = isRestrictedTabUrl(tabUrl);
  if (restrictedReason) {
    pickerCapability = false;
    regionCapability = false;
    pageSaveBlocked = !isBookmarkableUrl(tabUrl) || mode !== 'bookmark';
    if (currentRequest()) {
      renderDraft({
        mode: 'bookmark',
        url: tabUrl || 'https://example.com',
        title: activeTab?.title || '受限页面',
        html: '',
        excerpt: activeTab?.title || '',
        imageUrls: [],
        adapterName: '受限页面提示',
        warning: restrictedReason,
      });
    }
    if (currentRequest()) {
      extracting = false;
      updateSaveButtonState();
    }
    return;
  }

  try {
    const ensured = await chrome.runtime.sendMessage<{ ok: boolean; error?: string }>({
      type: 'ENSURE_CONTENT',
      tabId: activeTab?.id,
    });
    if (!ensured?.ok) throw new Error(ensured?.error || '脚本注入失败');
    if (!activeTab?.id) throw new Error('当前标签页不可用');
    const res = await chrome.tabs.sendMessage<{ ok: boolean; draft?: ExtractedClipDraft }>(activeTab.id, {
      type: 'EXTRACT',
      mode,
    });
    if (!currentRequest()) return;
    if (res?.ok && res.draft) {
      pageSaveBlocked = false;
      pickerCapability = true;
      regionCapability = true;
      renderDraft(res.draft);
      return;
    }
    throw new Error('未能解析当前页面');
  } catch (err) {
    if (!currentRequest()) return;
    pickerCapability = false;
    regionCapability = true;
    const detail = err instanceof Error && err.message ? `（${err.message}）` : '';
    if (mode === 'bookmark') {
      pageSaveBlocked = false;
      renderDraft({
        mode: 'bookmark',
        url: tabUrl,
        title: activeTab?.title || tabUrl,
        html: '',
        excerpt: activeTab?.title || '',
        imageUrls: [],
        adapterName: '网页书签（受限页兜底）',
        warning: `此页面不支持读取正文 DOM（如内置 PDF 查看器），但仍可通过「书签卡片」或「区域截图」保存。${detail}`,
      });
    } else {
      pageSaveBlocked = true;
      renderDraft({
        mode: 'bookmark',
        url: tabUrl,
        title: activeTab?.title || tabUrl,
        html: '',
        excerpt: activeTab?.title || '',
        imageUrls: [],
        adapterName: '受限页面提示',
        warning: `此页面受浏览器限制无法读取正文，可切换「书签卡片」或「区域截图」。${detail}`,
      });
    }
  } finally {
    if (currentRequest()) {
      extracting = false;
      updateSaveButtonState();
    }
  }
}

titleInput.addEventListener('input', () => {
  titleInput.dataset.dirty = 'true';
  markDraftEdited();
});

tagsInput.addEventListener('input', markDraftEdited);

notebookSelect.addEventListener('change', () => {
  prefs = {
    ...prefs,
    customSectionPinned: false,
    targetNotebookId: notebookSelect.value || undefined,
    targetSectionId: WEB_CLIP_DEFAULT_SECTION,
  };
  populateSections(notebookSelect.value);
  saveTargetPrefs(false);
  markDraftEdited();
});

sectionSelect.addEventListener('change', () => {
  const chosenId = sectionSelect.value;
  const chosenSec = currentCatalog?.sections.find((s) => s.id === chosenId);
  const isDefaultWebClip =
    !chosenId
    || chosenId === WEB_CLIP_DEFAULT_SECTION
    || chosenSec?.name.trim() === WEB_CLIP_SECTION_NAME;
  saveTargetPrefs(!isDefaultWebClip);
  markDraftEdited();
});

appendCheck.addEventListener('change', () => {
  saveTargetPrefs();
  markDraftEdited();
});

for (const btn of modeButtons) {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode as WebClipMode;
    if (mode) void extractMode(mode);
  });
}

pickerBtn.addEventListener('click', () => {
  const tabId = activeTab?.id;
  if (!tabId || !pickerCapability || connectionState !== 'ready' || saveInProgress) return;
  saveTargetPrefs();
  void chrome.runtime.sendMessage<{ ok: boolean; error?: string }>({
    type: 'ENSURE_CONTENT',
    tabId,
  }).then((ensured) => {
    if (!ensured?.ok) throw new Error(ensured?.error || '脚本注入失败');
    return chrome.tabs.sendMessage(tabId, { type: 'START_PICKER', ctx: currentContext() });
  }).then(() => window.close()).catch((err) => {
    showResult(err instanceof Error ? err.message : '无法启动模块点选', 'err');
  });
});

regionBtn.addEventListener('click', () => {
  const tabId = activeTab?.id;
  if (!tabId || !regionCapability || connectionState !== 'ready' || saveInProgress) return;
  saveTargetPrefs();
  void chrome.runtime.sendMessage<{ ok: boolean; error?: string }>({
    type: 'ENSURE_CONTENT',
    tabId,
  }).then((ensured) => {
    if (!ensured?.ok) throw new Error(ensured?.error || '脚本注入失败');
    return chrome.tabs.sendMessage(tabId, { type: 'START_REGION', ctx: currentContext() });
  }).then(() => window.close()).catch((err) => {
    showResult(err instanceof Error ? err.message : '无法启动区域截图', 'err');
  });
});

fullpageBtn.addEventListener('click', () => {
  const tabId = activeTab?.id;
  if (!tabId || !regionCapability || connectionState !== 'ready' || saveInProgress) return;
  saveTargetPrefs();
  void chrome.runtime.sendMessage<{ ok: boolean; error?: string }>({
    type: 'ENSURE_CONTENT',
    tabId,
  }).then((ensured) => {
    if (!ensured?.ok) throw new Error(ensured?.error || '脚本注入失败');
    return chrome.tabs.sendMessage(tabId, { type: 'START_FULLPAGE', ctx: currentContext() });
  }).then(() => window.close()).catch((err) => {
    showResult(err instanceof Error ? err.message : '无法启动整页截图', 'err');
  });
});

openAppBtn.addEventListener('click', () => {
  void chrome.runtime.sendMessage({ type: 'FOCUS_APP' }).catch(() => {});
  window.setTimeout(() => void recheckConnection(false), 1200);
});

recheckBtn.addEventListener('click', () => {
  void recheckConnection(true);
});

saveBtn.addEventListener('click', () => {
  if (saveInProgress || extracting || !currentDraft || connectionState !== 'ready' || !draftIsSavable() || isCurrentDraftSaved()) return;
  const selectedSec = currentCatalog?.sections.find((s) => s.id === sectionSelect.value);
  if (selectedSec?.locked && !appendCheck.checked) {
    showResult(`分节「${selectedSec.name}」已密码锁定，请先在星月笔记中解锁或改选其他分节`, 'err');
    return;
  }

  const signature = currentDraftSignature();
  const attemptId = startSaveAttempt(signature);
  const draft: ExtractedClipDraft = {
    ...currentDraft,
    title: titleInput.value.trim() || currentDraft.title,
    operationId: attemptId,
  };
  const snapshot = {
    mode: draft.mode,
    title: draft.title,
    assetCount: 0,
    missingAssetCount: 0,
  };
  saveInProgress = true;
  errorText = '';
  hideResult();
  updateSaveButtonState();

  void chrome.runtime
    .sendMessage<SaveResponse>({
      type: 'SAVE_DRAFT_CLIP',
      draft,
      ctx: currentContext(),
    })
    .then((res) => {
      if (res?.ok) {
        snapshot.assetCount = res.assetCount ?? 0;
        snapshot.missingAssetCount = res.missingAssetCount ?? 0;
        lastDraftRecord = {
          ...(lastDraftRecord ?? { signature, clipId: attemptId }),
          signature,
          clipId: attemptId,
          saved: true,
          ...(res.pageId ? { pageId: res.pageId } : {}),
          savedAt: Date.now(),
        };
        persistDraftRecord();
        errorText = '';
        if (snapshot.missingAssetCount > 0) {
          showResult(`已保存成功，但有 ${snapshot.missingAssetCount} 张图片未能保存为本地图片。可改用“区域截图”或重新剪辑。`, 'warn');
        } else {
          const extra = snapshot.assetCount ? `（含 ${snapshot.assetCount} 张本地图片）` : '';
          showResult(`已成功保存到星月笔记${extra}`, 'ok');
        }
      } else {
        errorText = res?.error || '保存失败，请重试';
        showResult(errorText, 'err');
        if (res?.desktopState) {
          connectionState = res.desktopState;
          renderConnectionPill();
        }
        void recheckConnection(false);
      }
    })
    .catch((err) => {
      errorText = err instanceof Error ? err.message : '保存失败，请重试';
      showResult(errorText, 'err');
      void recheckConnection(false);
    })
    .finally(() => {
      saveInProgress = false;
      updateSaveButtonState();
    });
});

queueOfflineBtn.addEventListener('click', () => {
  if (!currentDraft || !draftIsSavable() || saveInProgress || extracting || flushInProgress) return;
  if (offlineQueue.length >= MAX_OFFLINE_QUEUE_ITEMS) {
    showResult(`离线队列已达上限（${MAX_OFFLINE_QUEUE_ITEMS} 条），请先启动桌面端发送或清空部分记录`, 'warn');
    return;
  }
  const signature = currentDraftSignature();
  const attemptId = startSaveAttempt(signature);
  if (offlineQueue.some((item) => item.id === attemptId)) {
    showResult('该条剪辑已在离线队列中', 'warn');
    return;
  }
  const draft: ExtractedClipDraft = {
    ...currentDraft,
    title: titleInput.value.trim() || currentDraft.title,
    operationId: attemptId,
  };
  offlineQueue.push({
    id: attemptId,
    draft,
    ctx: currentContext(),
    createdAt: Date.now(),
  });
  void saveOfflineQueue().then(() => {
    showResult('已暂存到离线队列，桌面端启动后点击「立即发送」即可入库', 'ok');
  });
});

flushQueueBtn.addEventListener('click', () => {
  if (flushInProgress || saveInProgress || connectionState !== 'ready' || offlineQueue.length === 0) return;
  flushInProgress = true;
  renderOfflineQueue();
  updateSaveButtonState();

  void (async () => {
    const remaining: OfflineClipItem[] = [];
    let sentCount = 0;
    let failedCount = 0;

    for (const item of offlineQueue) {
      try {
        const res = await chrome.runtime.sendMessage<SaveResponse>({
          type: 'SAVE_DRAFT_CLIP',
          draft: item.draft,
          ctx: item.ctx,
        });
        if (res?.ok) {
          sentCount += 1;
        } else {
          failedCount += 1;
          remaining.push(item);
        }
      } catch {
        failedCount += 1;
        remaining.push(item);
      }
    }

    offlineQueue = remaining;
    flushInProgress = false;
    await saveOfflineQueue();
    updateSaveButtonState();

    if (failedCount === 0) {
      showResult(`离线队列已全部发送（共 ${sentCount} 条）`, 'ok');
    } else if (sentCount > 0) {
      showResult(`已发送 ${sentCount} 条，仍有 ${failedCount} 条失败并保留在队列中`, 'warn');
    } else {
      showResult(`离线队列发送失败（${failedCount} 条），请确认桌面端状态后重试`, 'err');
      void recheckConnection(false);
    }
  })();
});

clearQueueBtn.addEventListener('click', () => {
  if (flushInProgress || saveInProgress || offlineQueue.length === 0) return;
  offlineQueue = [];
  void saveOfflineQueue().then(() => {
    showResult('已清空离线队列', 'ok');
  });
});

exportMdBtn.addEventListener('click', () => {
  if (!currentDraft) return;
  const payload: WebClipPayload = {
    clipId: lastDraftRecord?.clipId ?? createClipId(),
    url: currentDraft.url,
    title: titleInput.value.trim() || currentDraft.title,
    mode: currentDraft.mode,
    html: currentDraft.html,
    excerpt: currentDraft.excerpt,
    siteName: currentDraft.siteName,
    author: currentDraft.author,
    tags: parseTags(),
    clippedAt: Date.now(),
  };
  const md = clipPayloadToMarkdown(payload);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${payload.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || 'web-clip'}.md`;
  a.click();
  URL.revokeObjectURL(url);
  showResult('已导出 Markdown 文件，可直接拖入星月笔记打开', 'ok');
});

void chrome.tabs.query({ active: true, currentWindow: true }).then(async (tabs) => {
  activeTab = tabs[0] ?? null;
  await loadDraftRecord();
  await loadOfflineQueue();
  await recheckConnection(true);
  const initialMode = prefs.defaultMode === 'selection' || prefs.defaultMode === 'bookmark'
    ? prefs.defaultMode
    : 'article';
  await extractMode(initialMode, false);
}).catch((err) => {
  currentCatalog = null;
  prefs = {};
  setConnectionState('offline');
  populateCatalog(undefined);
  showWarning(err instanceof Error ? err.message : '无法读取当前标签页');
});
