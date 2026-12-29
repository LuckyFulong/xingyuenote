import { useEffect, useMemo, useState } from 'react';
import { ArrowReset24Regular, Dismiss16Regular, Keyboard24Regular } from '@fluentui/react-icons';
import { isTauriRuntime, tauriInvoke } from '../../platform';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import {
  buildDefaultShortcutEnabledMap,
  eventToBinding,
  findShortcutConflicts,
  loadShortcutEnabledMap,
  loadShortcuts,
  normalizeBinding,
  resetShortcuts,
  saveShortcutEnabledMap,
  saveShortcuts,
  SHORTCUT_DEFINITIONS,
  type ShortcutActionId,
  type ShortcutEnabledMap,
  type ShortcutMap,
} from './shortcutsConfig';

const CATEGORIES = ['搜索与导航', '编辑与插入', '面板与窗口'] as const;

export function ShortcutsSection() {
  const notify = useStore((s) => s.notify);
  const isDesktop = isTauriRuntime();
  const [map, setMap] = useState<ShortcutMap>(() => loadShortcuts());
  const [enabledMap, setEnabledMap] = useState<ShortcutEnabledMap>(() => loadShortcutEnabledMap());
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);

  const conflicts = useMemo(() => findShortcutConflicts(map, enabledMap), [map, enabledMap]);

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    void tauriInvoke<string>('desktop_shortcut_label')
      .then((label) => {
        if (!active || typeof label !== 'string') return;
        const normalized = label.trim() ? normalizeBinding(label) : '';
        if (!normalized) return;
        setMap((prev) => {
          if (prev.quickNote === normalized) return prev;
          const next = { ...prev, quickNote: normalized };
          saveShortcuts(next);
          return next;
        });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [isDesktop]);

  const syncGlobalQuickNote = async (
    nextBinding: string,
    prevMap: ShortcutMap,
    updatedMap: ShortcutMap,
    prevEnabled: ShortcutEnabledMap,
    updatedEnabled: ShortcutEnabledMap,
  ): Promise<boolean> => {
    if (!isDesktop) return true;
    const effective = updatedEnabled.quickNote ? nextBinding : '';
    try {
      const applied = await tauriInvoke<string>('set_quick_note_shortcut', { binding: effective });
      const normalized = applied.trim() ? normalizeBinding(applied) : '';
      const syncedMap = updatedEnabled.quickNote
        ? { ...updatedMap, quickNote: normalized }
        : updatedMap;
      setMap(syncedMap);
      saveShortcuts(syncedMap);
      setEnabledMap(updatedEnabled);
      saveShortcutEnabledMap(updatedEnabled);
      return true;
    } catch (error) {
      setMap(prevMap);
      saveShortcuts(prevMap);
      setEnabledMap(prevEnabled);
      saveShortcutEnabledMap(prevEnabled);
      notify(`全局快捷键更新失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };

  const applyBinding = (id: ShortcutActionId, next: string) => {
    const prevMap = loadShortcuts();
    const prevEnabled = loadShortcutEnabledMap();
    const updated = { ...prevMap, [id]: next };
    const updatedEnabled = next
      ? { ...prevEnabled, [id]: true }
      : prevEnabled;
    setMap(updated);
    saveShortcuts(updated);
    if (updatedEnabled !== prevEnabled) {
      setEnabledMap(updatedEnabled);
      saveShortcutEnabledMap(updatedEnabled);
    }
    setRecordingId(null);

    if (id === 'quickNote' && isDesktop) {
      void syncGlobalQuickNote(next, prevMap, updated, prevEnabled, updatedEnabled).then((ok) => {
        if (!ok) return;
        if (!next) {
          notify('已取消全局快捷键「新建快速笔记」');
          return;
        }
        const nextConflicts = findShortcutConflicts(updated, updatedEnabled);
        if (nextConflicts[id]) {
          notify(`全局快捷键已设为 ${next}（注意：${nextConflicts[id]}）`);
        } else {
          notify(`全局快捷键「新建快速笔记」已更新为 ${next}`);
        }
      });
      return;
    }

    if (!next) {
      notify('已取消该快捷键（未设置）');
      return;
    }
    const nextConflicts = findShortcutConflicts(updated, updatedEnabled);
    if (nextConflicts[id]) {
      notify(`已设为 ${next}（注意：${nextConflicts[id]}）`);
    } else {
      notify(`快捷键已更新为 ${next}`);
    }
  };

  const toggleShortcutEnabled = (id: ShortcutActionId) => {
    const def = SHORTCUT_DEFINITIONS.find((d) => d.id === id);
    const prevEnabled = loadShortcutEnabledMap();
    const prevMap = loadShortcuts();
    const nextVal = !prevEnabled[id];
    const updatedEnabled = { ...prevEnabled, [id]: nextVal };
    const updatedMap = nextVal && !prevMap[id] && def?.defaultBinding
      ? { ...prevMap, [id]: def.defaultBinding }
      : prevMap;

    setEnabledMap(updatedEnabled);
    saveShortcutEnabledMap(updatedEnabled);
    if (updatedMap !== prevMap) {
      setMap(updatedMap);
      saveShortcuts(updatedMap);
    }
    if (recordingId === id && !nextVal) {
      setRecordingId(null);
    }

    if (id === 'quickNote' && isDesktop) {
      void syncGlobalQuickNote(updatedMap.quickNote, prevMap, updatedMap, prevEnabled, updatedEnabled).then((ok) => {
        if (!ok) return;
        notify(nextVal ? `已开启全局快捷键「新建快速笔记」（${updatedMap.quickNote}）` : '已关闭全局快捷键「新建快速笔记」');
      });
      return;
    }

    const label = def?.label ?? '该快捷键';
    if (nextVal) {
      const nextConflicts = findShortcutConflicts(updatedMap, updatedEnabled);
      notify(
        nextConflicts[id]
          ? `已开启「${label}」（注意：${nextConflicts[id]}）`
          : `已开启「${label}」（${updatedMap[id] || '未设置'}）`,
      );
    } else {
      notify(`已关闭「${label}」快捷键`);
    }
  };

  useEffect(() => {
    if (!recordingId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecordingId(null);
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.altKey && !event.metaKey) {
        applyBinding(recordingId, '');
        return;
      }
      const next = eventToBinding(event);
      if (!next) return;
      applyBinding(recordingId, next);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingId, map, enabledMap, notify, isDesktop]);

  const handleReset = () => {
    const prevMap = map;
    const prevEnabled = enabledMap;
    const nextMap = resetShortcuts();
    const nextEnabled = buildDefaultShortcutEnabledMap();
    setMap(nextMap);
    setEnabledMap(nextEnabled);
    if (isDesktop && (nextMap.quickNote !== prevMap.quickNote || nextEnabled.quickNote !== prevEnabled.quickNote)) {
      void syncGlobalQuickNote(nextMap.quickNote, prevMap, nextMap, prevEnabled, nextEnabled);
    }
    notify('已恢复默认快捷键（仅默认开启高频快捷键）');
  };

  return (
    <div className="settings-card">
      <section className="setting-section">
        <h3><FluentIcon icon={Keyboard24Regular} size={16} /> 自定义快捷键</h3>
        <div className="shortcuts-preset-row">
          <span className="setting-note" style={{ margin: 0 }}>
            默认仅开启高频常用快捷键，其余快捷键可按需点击右侧开关开启或自定义按键。
          </span>
          <button type="button" className="btn compact" onClick={handleReset}>
            <FluentIcon icon={ArrowReset24Regular} size={14} /> 恢复默认
          </button>
        </div>
        <p className="setting-note" style={{ margin: '0 0 10px' }}>
          点击按键框后按下新组合键（需含 Ctrl / Alt / Shift），按 Esc 取消；使用最右侧开关可随时单独启用或停用。
        </p>

        {CATEGORIES.map((category) => (
          <div key={category} style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
              {category}
            </div>
            {SHORTCUT_DEFINITIONS.filter((d) => d.category === category).map((def) => {
              const isRecording = recordingId === def.id;
              const isEnabled = enabledMap[def.id];
              const binding = map[def.id];
              const isEmpty = !binding;
              const conflict = conflicts[def.id];
              return (
                <div key={def.id} className={`shortcut-row ${!isEnabled ? 'is-disabled' : ''}`}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, color: 'var(--text)' }}>
                      <span>{def.label}</span>
                      {def.global && isDesktop && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                            color: 'var(--accent-ink)',
                          }}
                        >
                          全局生效
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{def.description}</div>
                    {conflict && <div className="shortcut-conflict-hint">{conflict}</div>}
                  </div>
                  <div className="shortcut-actions">
                    <button
                      type="button"
                      className={`shortcut-record-btn ${isRecording ? 'is-recording' : ''} ${conflict ? 'is-conflict' : ''} ${!isRecording && isEmpty ? 'is-empty' : ''} ${!isEnabled ? 'is-off' : ''}`}
                      onClick={() => setRecordingId(isRecording ? null : def.id)}
                      title={isEnabled ? '点击修改快捷键' : '当前已关闭，点击可修改并自动开启'}
                    >
                      {isRecording ? '请按下组合键…' : (binding || '未设置')}
                    </button>
                    {!isEmpty && !isRecording && (
                      <button
                        type="button"
                        className="shortcut-clear-btn"
                        title="清空按键"
                        aria-label={`清空「${def.label}」快捷键`}
                        onClick={() => applyBinding(def.id, '')}
                      >
                        <FluentIcon icon={Dismiss16Regular} size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`switch shortcut-enable-switch ${isEnabled ? 'is-on' : ''}`}
                      role="switch"
                      aria-checked={isEnabled}
                      aria-pressed={isEnabled}
                      aria-label={`启用「${def.label}」快捷键`}
                      title={isEnabled ? '点击停用此快捷键' : '点击启用此快捷键'}
                      onClick={() => toggleShortcutEnabled(def.id)}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </section>
    </div>
  );
}
