import { useStore } from '../../store';
import { clearToastAction, getToastAction } from './toastAction';

type ToastTone = 'default' | 'success' | 'error';

function detectTone(message: string): ToastTone {
  if (/失败|错误|无法|冲突|超出|无效|未检测到|已失效|受密码保护/.test(message)) return 'error';
  if (/已保存|已同步|已恢复|已复制|成功|已开启|已完成/.test(message)) return 'success';
  return 'default';
}

export function Toast() {
  const toast = useStore((s) => s.toast);
  const undoStackLen = useStore((s) => s.undoStack.length);
  const latestTrashId = useStore((s) => s.trash[0]?.id ?? null);

  if (!toast) return null;

  const tone = detectTone(toast);
  const customAction = getToastAction(toast);
  const canUndoBlock = toast.includes('已删除内容块') && undoStackLen > 0;
  const canUndoTrash = (toast.includes('移至回收站') || toast.includes('移入回收站')) && Boolean(latestTrashId);

  const handleUndo = () => {
    if (customAction) {
      const fn = customAction.onAction;
      clearToastAction();
      fn();
      return;
    }
    const state = useStore.getState();
    if (canUndoBlock) {
      state.undo();
      state.notify('已撤销删除');
    } else if (canUndoTrash && latestTrashId) {
      void state.restoreTrash(latestTrashId).then(() => {
        useStore.getState().notify('已从回收站恢复');
      });
    }
  };

  return (
    <div
      className={`toast is-${tone}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {tone !== 'default' && <span className={`toast-dot is-${tone}`} aria-hidden="true" />}
      <span className="toast-text">{toast}</span>
      {(customAction || canUndoBlock || canUndoTrash) && (
        <button type="button" className="toast-undo-btn" onClick={handleUndo}>
          {customAction ? customAction.label : '撤销'}
        </button>
      )}
    </div>
  );
}
