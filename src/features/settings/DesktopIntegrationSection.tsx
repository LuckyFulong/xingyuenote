import { useEffect, useState } from 'react';
import {
  ArrowSync24Regular,
  Copy24Regular,
  FolderOpen24Regular,
  Globe24Regular,
} from '@fluentui/react-icons';
import {
  checkForAppUpdate,
  DOMESTIC_DOWNLOAD_PASSCODE,
  openDomesticDownloadPage,
  openUpdateModal,
} from '../../appUpdater';
import { tauriInvoke } from '../../platform';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';

interface ClipperServerStatus {
  enabled: boolean;
  running: boolean;
  port: number | null;
  lastError: string | null;
  lastRequestAt: number | null;
  pendingCount: number;
}

interface BundledExtensionInfo {
  available: boolean;
  path: string;
  version: string | null;
  extensionId: string;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('剪贴板写入失败');
  }
}

export function DesktopIntegrationSection() {
  const notify = useStore((s) => s.notify);
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [shortcut, setShortcut] = useState('Ctrl+Alt+N');
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<string | null>(null);
  const [clipperStatus, setClipperStatus] = useState<ClipperServerStatus | null>(null);
  const [clipperBusy, setClipperBusy] = useState(false);
  const [extInfo, setExtInfo] = useState<BundledExtensionInfo | null>(null);
  const [extBusy, setExtBusy] = useState(false);

  const refreshClipperStatus = async () => {
    try {
      const next = await tauriInvoke<ClipperServerStatus>('get_clipper_server_status');
      setClipperStatus(next);
    } catch {
      /* ignore when unavailable */
    }
    try {
      const info = await tauriInvoke<BundledExtensionInfo>('get_bundled_clipper_extension_info');
      setExtInfo(info);
    } catch {
      /* ignore when unavailable */
    }
  };

  useEffect(() => {
    let active = true;
    const syncShortcutLabel = () => {
      void tauriInvoke<string>('desktop_shortcut_label')
        .then((label) => { if (active && typeof label === 'string') setShortcut(label || '未设置'); })
        .catch(() => {});
    };
    void tauriInvoke<boolean>('get_autostart_enabled')
      .then((enabled) => { if (active) setAutostart(Boolean(enabled)); })
      .catch(() => { if (active) setAutostart(false); });
    syncShortcutLabel();
    void tauriInvoke<ClipperServerStatus>('get_clipper_server_status')
      .then((status) => { if (active) setClipperStatus(status); })
      .catch(() => {});
    void tauriInvoke<BundledExtensionInfo>('get_bundled_clipper_extension_info')
      .then((info) => { if (active) setExtInfo(info); })
      .catch(() => {});
    window.addEventListener('xingyuenote:shortcuts-changed', syncShortcutLabel);
    return () => {
      active = false;
      window.removeEventListener('xingyuenote:shortcuts-changed', syncShortcutLabel);
    };
  }, []);

  const toggleAutostart = async () => {
    if (autostartBusy || autostart === null) return;
    setAutostartBusy(true);
    try {
      const next = await tauriInvoke<boolean>('set_autostart_enabled', { enabled: !autostart });
      setAutostart(Boolean(next));
      notify(next ? '已开启开机静默自启（后台启动到系统托盘）' : '已关闭开机自动启动');
    } catch (error) {
      notify(error instanceof Error ? error.message : '设置开机自启失败');
    } finally {
      setAutostartBusy(false);
    }
  };

  const toggleClipperServer = async () => {
    if (clipperBusy || !clipperStatus) return;
    setClipperBusy(true);
    try {
      const next = await tauriInvoke<ClipperServerStatus>('set_clipper_server_enabled', {
        enabled: !clipperStatus.enabled,
      });
      setClipperStatus(next);
      notify(next.running && next.port ? `网页剪辑插件服务已开启（端口 ${next.port}）` : '网页剪辑插件服务已关闭');
    } catch (error) {
      notify(error instanceof Error ? error.message : '切换网页剪辑服务失败');
    } finally {
      setClipperBusy(false);
    }
  };

  const openBundledExtensionDir = async () => {
    if (extBusy) return;
    setExtBusy(true);
    try {
      const openedPath = await tauriInvoke<string>('open_bundled_clipper_extension_dir');
      setExtInfo((prev) => (prev ? { ...prev, available: true, path: openedPath } : prev));
      notify('已打开内置浏览器插件文件夹');
    } catch (error) {
      notify(error instanceof Error ? error.message : '打开插件文件夹失败');
    } finally {
      setExtBusy(false);
    }
  };

  const copyBundledExtensionPath = async () => {
    if (!extInfo?.path) return;
    try {
      await copyTextToClipboard(extInfo.path);
      notify('已复制插件文件夹路径，可在浏览器加载扩展时直接粘贴');
    } catch (error) {
      notify(error instanceof Error ? error.message : '复制插件路径失败');
    }
  };

  const checkUpdates = async () => {
    if (updateBusy) return;
    setUpdateBusy(true);
    setUpdateStatus('正在检查更新…');
    try {
      const result = await checkForAppUpdate();
      if (!result.available) {
        setUpdateStatus(`当前已是最新版本（v${result.currentVersion}）`);
        return;
      }
      setUpdateStatus(`发现新版本 v${result.version}`);
      openUpdateModal(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setUpdateStatus(`检查更新失败：${message}。如国内网络无法直连 GitHub，请点击「国内网盘下载」（提取码 ${DOMESTIC_DOWNLOAD_PASSCODE}）手动获取最新版。`);
    } finally {
      setUpdateBusy(false);
    }
  };

  const handleOpenDomesticDownload = async () => {
    const copied = await openDomesticDownloadPage();
    notify(
      copied
        ? `已打开国内网盘下载页，提取码 ${DOMESTIC_DOWNLOAD_PASSCODE} 已自动复制到剪贴板`
        : `已打开国内网盘下载页（提取码：${DOMESTIC_DOWNLOAD_PASSCODE}）`,
    );
  };

  const clipperSummary = !clipperStatus
    ? '正在检测本地网页剪辑服务…'
    : clipperStatus.running && clipperStatus.port
      ? `运行中 · 127.0.0.1:${clipperStatus.port}${clipperStatus.lastRequestAt ? ` · 最近连接 ${new Date(clipperStatus.lastRequestAt).toLocaleTimeString('zh-CN')}` : ''}`
      : clipperStatus.lastError
        ? `启动失败：${clipperStatus.lastError}`
        : '已关闭（开启后浏览器扩展可实时连接本机）';

  return (
    <>
      <section className="setting-section">
        <h3>
          <FluentIcon icon={Globe24Regular} size={15} /> 网页剪辑浏览器插件
        </h3>
        <p className="setting-note">
          配合 Chrome / Edge 浏览器扩展「星月网页剪辑（XingYue Web Clipper）」使用，可将网页正文、划词选区、DOM 模块、区域截图、分页高清整页截图或书签直接保存到笔记本。
        </p>
        <div className="setting-row">
          <span>自动开启本地剪辑接收服务</span>
          <button
            className={`switch ${clipperStatus?.enabled ? 'is-on' : ''}`}
            onClick={() => { void toggleClipperServer(); }}
            role="switch"
            aria-pressed={Boolean(clipperStatus?.enabled)}
            aria-checked={Boolean(clipperStatus?.enabled)}
            aria-label="自动开启本地剪辑接收服务"
            disabled={clipperBusy || !clipperStatus}
          >
            <span className="switch-knob" />
          </button>
        </div>
        <p className="setting-note" role="status">
          服务状态：{clipperSummary}
        </p>
        {extInfo?.available ? (
          <>
            <p className="setting-note">
              本应用已内置最新浏览器插件{extInfo.version ? `（v${extInfo.version}）` : ''}，无需单独下载解压，且会随桌面端更新自动同步到固定目录：
              <br />
              <code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{extInfo.path}</code>
            </p>
            <p className="setting-note">
              3 步完成浏览器安装：① 在 Edge / Chrome 地址栏打开 <code>edge://extensions</code> 或 <code>chrome://extensions</code>；② 开启右上角「开发人员模式」；③ 点击「加载解压缩的扩展」，选择下方打开的文件夹（或直接粘贴已复制的路径）即可自动连接本机。
            </p>
          </>
        ) : (
          <p className="setting-note">
            安装方式：在 Edge / Chrome 扩展管理页（<code>edge://extensions</code> 或 <code>chrome://extensions</code>）开启「开发人员模式」，点击「加载解压缩的扩展」并选择官方发布的浏览器扩展文件夹即可自动连接本机。
          </p>
        )}
        <div className="button-row">
          {extInfo?.available && (
            <>
              <button className="btn" disabled={extBusy} onClick={() => { void openBundledExtensionDir(); }}>
                <FluentIcon icon={FolderOpen24Regular} size={15} /> 打开插件文件夹
              </button>
              <button className="btn" onClick={() => { void copyBundledExtensionPath(); }}>
                <FluentIcon icon={Copy24Regular} size={15} /> 复制插件路径
              </button>
            </>
          )}
          <button className="btn" onClick={() => { void refreshClipperStatus(); }}>
            <FluentIcon icon={ArrowSync24Regular} size={15} /> 刷新连接状态
          </button>
        </div>
      </section>

      <section className="setting-section">
        <h3>
          <FluentIcon icon={ArrowSync24Regular} size={15} /> 桌面集成（Windows 桌面版）
        </h3>
        <p className="setting-note">
          关闭窗口后应用会留在系统托盘；托盘菜单可显示主窗口、新建快速笔记或退出。
          按 <kbd>{shortcut}</kbd> 可随时唤起并新建快速笔记；双击 .md / .markdown / .txt
          文件时会用本应用打开并导入为新页面。
        </p>
        <div className="setting-row">
          <span>开机静默自启（后台启动到系统托盘）</span>
          <button
            className={`switch ${autostart ? 'is-on' : ''}`}
            onClick={() => { void toggleAutostart(); }}
            role="switch"
            aria-pressed={Boolean(autostart)}
            aria-checked={Boolean(autostart)}
            aria-label="开机静默自启（后台启动到系统托盘）"
            disabled={autostartBusy || autostart === null}
          >
            <span className="switch-knob" />
          </button>
        </div>
        <div className="button-row">
          <button className="btn" disabled={updateBusy} onClick={() => { void checkUpdates(); }}>
            <FluentIcon icon={ArrowSync24Regular} size={15} /> 检查更新
          </button>
          <button className="btn" onClick={() => { void handleOpenDomesticDownload(); }}>
            <FluentIcon icon={Globe24Regular} size={15} /> 国内网盘下载（码：{DOMESTIC_DOWNLOAD_PASSCODE}）
          </button>
        </div>
        <p className="setting-note">
          国内网络无法访问 GitHub 时，可点击「国内网盘下载」打开蓝奏云官方文件夹手动下载新版覆盖安装（提取码 <code>{DOMESTIC_DOWNLOAD_PASSCODE}</code>，点击自动复制），覆盖安装不会丢失本地笔记。
        </p>
        {updateStatus && <p className="setting-note" role="status">{updateStatus}</p>}
      </section>
    </>
  );
}
