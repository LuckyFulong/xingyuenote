import { useState } from 'react';
import { Dismiss24Regular, Warning24Regular } from '@fluentui/react-icons';
import { FluentIcon } from './FluentIcon';
import { useStore } from '../../store';
import { allowNextUnload } from '../../db';
import { download } from '../../utils';
import { confirmDialog } from './ConfirmDialog';

export function ConflictBanner() {
  const conflict = useStore((s) => s.conflict);
  const dismiss = useStore((s) => s.dismissConflict);
  const [exporting, setExporting] = useState(false);

  if (!conflict) return null;

  return (
    <div className="conflict-banner" role="alert">
      <FluentIcon icon={Warning24Regular} size={15} />
      <span>另一个标签页有更改。若保存冲突，本页草稿不会覆盖它；重新加载前请先导出草稿。</span>
      <button
        className="conflict-action"
        disabled={exporting}
        onClick={async () => {
          setExporting(true);
          try {
            const json = await useStore.getState().exportJSON();
            const savedPath = await download(`xingyuenote-draft-${Date.now()}.json`, json);
            useStore.getState().notify(savedPath ? `草稿已导出：${savedPath}` : '草稿已导出');
          } catch (error) {
            useStore.getState().notify(`导出失败：${(error as Error).message}`);
          } finally {
            setExporting(false);
          }
        }}
      >
        {exporting ? '正在导出…' : '导出草稿'}
      </button>
      <button className="conflict-action" onClick={async () => {
        if (await confirmDialog({ title: '重新加载页面', message: '重新加载会丢失本标签页尚未保存的更改。请先导出草稿，确定重新加载吗？', confirmLabel: '重新加载' })) {
          allowNextUnload();
          window.location.reload();
        }
      }}>
        重新加载
      </button>
      <button className="conflict-close" onClick={dismiss} title="忽略">
        <FluentIcon icon={Dismiss24Regular} size={14} />
      </button>
    </div>
  );
}
