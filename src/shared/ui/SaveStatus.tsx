import { useSyncExternalStore } from 'react';
import { Warning24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';
import {
  flush,
  getSaveErrorKind,
  getSaveStatus,
  hasHistoryGap,
  hasPendingHistory,
  retryPageHistory,
  subscribeHistoryGap,
  subscribeSaveStatus,
} from '../../db';

export function SaveStatus() {
  const status = useSyncExternalStore(subscribeSaveStatus, getSaveStatus);
  const historyGap = useSyncExternalStore(subscribeHistoryGap, hasHistoryGap);
  const pendingHistory = useSyncExternalStore(subscribeHistoryGap, hasPendingHistory);

  if (status !== 'error') {
    if (historyGap || pendingHistory) {
      return (
        <div className="save-error-banner" role="alert">
          <FluentIcon icon={Warning24Regular} size={15} />
          {historyGap && <span>曾有历史快照因空间不足未记录，无法恢复。</span>}
          {pendingHistory && (
            <>
              <span>另有待写入历史记录。</span>
              <button type="button" onClick={() => { void retryPageHistory().catch(() => {}); }}>
                重试待写历史
              </button>
            </>
          )}
        </div>
      );
    }
    return null;
  }

  return (
    <div className="save-error-banner" role="alert">
      <FluentIcon icon={Warning24Regular} size={15} />
      <span>
        {getSaveErrorKind() === 'conflict'
          ? '保存冲突：另一个标签页已更新此页面。草稿仍在当前页面中，请先导出草稿，再选择重新加载或继续重试。'
          : getSaveErrorKind() === 'quota'
            ? '保存失败：本地存储空间不足，更改仍在当前页面中。请清理空间后重试，关闭或刷新会丢失未保存的更改。'
            : '保存失败，更改仍在当前页面中。请重试；关闭或刷新页面会丢失未保存的更改。'}
      </span>
      <button type="button" onClick={() => { void flush().catch(() => {}); }}>重试保存</button>
    </div>
  );
}
