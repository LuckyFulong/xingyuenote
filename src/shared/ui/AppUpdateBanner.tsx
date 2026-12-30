import { useEffect, useSyncExternalStore } from 'react';
import {
  cancelAndroidApkDownload,
  closeUpdateModal,
  dismissUpdateBanner,
  DOMESTIC_DOWNLOAD_PASSCODE,
  getAppUpdateState,
  ignoreCurrentUpdateVersion,
  openDomesticDownloadPage,
  openUpdateFallbackInBrowser,
  openUpdateModal,
  resumeAndroidApkInstall,
  scheduleSilentStartupUpdateCheck,
  startActiveUpdateInstall,
  subscribeAppUpdate,
} from '../../appUpdater';
import { useStore } from '../../store';
import './AppUpdateBanner.css';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AppUpdateBanner() {
  const state = useSyncExternalStore(subscribeAppUpdate, getAppUpdateState);

  useEffect(() => {
    return scheduleSilentStartupUpdateCheck(5_000);
  }, []);

  const info = state.update;
  const showBanner = Boolean(state.bannerVisible && info?.available && !state.modalOpen);
  const showModal = Boolean(state.modalOpen && info?.available);

  if (!showBanner && !showModal) return null;

  const isAndroid = info?.platform === 'android';
  const progress = state.apkProgress;
  const needsPermission = isAndroid && progress?.status === 'permission_required';
  const isDownloadingApk = isAndroid && state.busy && progress?.status === 'downloading';

  return (
    <>
      {showBanner && info && (
        <div className="app-update-pill" role="status" aria-live="polite">
          <span className="app-update-pill-dot" aria-hidden="true" />
          <span className="app-update-pill-text">
            发现新版本 <strong>v{info.version}</strong>
          </span>
          <button
            type="button"
            className="app-update-pill-btn is-primary"
            onClick={() => openUpdateModal(info)}
          >
            查看更新
          </button>
          <button
            type="button"
            className="app-update-pill-btn"
            onClick={ignoreCurrentUpdateVersion}
            title="忽略此版本，直到下一个版本发布前不再提示"
          >
            忽略
          </button>
          <button
            type="button"
            className="app-update-pill-close"
            aria-label="关闭更新提示"
            onClick={dismissUpdateBanner}
          >
            ×
          </button>
        </div>
      )}

      {showModal && info && (
        <div
          className="app-update-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-update-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !state.busy) closeUpdateModal();
          }}
        >
          <div className="app-update-modal">
            <div className="app-update-modal-header">
              <h3 id="app-update-title">发现新版本 v{info.version}</h3>
              <span className="app-update-version-badge">
                v{info.currentVersion} → v{info.version}
              </span>
            </div>

            <div className="app-update-notes">
              {info.notes ? (
                <pre className="app-update-notes-text">{info.notes.slice(0, 1500)}</pre>
              ) : (
                <p className="app-update-notes-empty">
                  本次更新包含问题修复与体验优化，升级不会影响你的本地笔记数据。
                </p>
              )}
            </div>

            {isDownloadingApk && progress && (
              <div className="app-update-progress-wrap" aria-live="polite">
                <div className="app-update-progress-track">
                  <div
                    className={`app-update-progress-fill ${progress.totalBytes <= 0 ? 'is-indeterminate' : ''}`}
                    style={progress.totalBytes > 0 ? { width: `${Math.min(100, Math.max(4, progress.percent))}%` } : undefined}
                  />
                </div>
                <div className="app-update-progress-meta">
                  <span>
                    {progress.totalBytes > 0
                      ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                      : `已下载 ${formatBytes(progress.downloadedBytes)}`}
                  </span>
                  {progress.totalBytes > 0 && <span>{progress.percent}%</span>}
                </div>
              </div>
            )}

            {state.statusMessage && (
              <p className="app-update-status" role="status">{state.statusMessage}</p>
            )}
            {state.errorMessage && (
              <p className="app-update-error" role="alert">{state.errorMessage}</p>
            )}

            <div className="app-update-actions">
              {needsPermission ? (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => { void resumeAndroidApkInstall(); }}
                >
                  继续安装
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={state.busy}
                  onClick={() => { void startActiveUpdateInstall(); }}
                >
                  {state.busy
                    ? (isAndroid ? '正在下载…' : '正在更新…')
                    : (isAndroid ? '立即下载并安装' : '下载并安装重启')}
                </button>
              )}

              {isDownloadingApk ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => { void cancelAndroidApkDownload(); }}
                >
                  取消下载
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={state.busy}
                    onClick={() => {
                      void openDomesticDownloadPage().then((copied) => {
                        useStore.getState().notify(
                          copied
                            ? `已打开国内网盘，提取码 ${DOMESTIC_DOWNLOAD_PASSCODE} 已自动复制`
                            : `已打开国内网盘（提取码：${DOMESTIC_DOWNLOAD_PASSCODE}）`,
                        );
                      });
                    }}
                  >
                    国内网盘下载（码：{DOMESTIC_DOWNLOAD_PASSCODE}）
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={state.busy}
                    onClick={() => { void openUpdateFallbackInBrowser(); }}
                  >
                    GitHub 下载
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={state.busy}
                    onClick={closeUpdateModal}
                  >
                    稍后再说
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
