import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarLtr24Regular, Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import type { Page } from '../../types';

function dateKeyOf(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTimeHM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function CalendarSidebar({ onClose }: { onClose: () => void }) {
  const today = new Date();
  const todayKey = dateKeyOf(today.getTime());

  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth() + 1); // 1..12
  const [selectedKey, setSelectedKey] = useState(todayKey);
  const [dateMode, setDateMode] = useState<'updated' | 'created'>('updated');

  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);

  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const currentPageId = useStore((s) => s.currentPageId);
  const selectPage = useStore((s) => s.selectPage);

  const sectionById = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);

  const pagesByDate = useMemo(() => {
    const map = new Map<string, Page[]>();
    for (const page of pages) {
      const ts = dateMode === 'created' ? page.createdAt : page.updatedAt;
      if (!ts) continue;
      const key = dateKeyOf(ts);
      const list = map.get(key) ?? [];
      list.push(page);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const ta = dateMode === 'created' ? a.createdAt : a.updatedAt;
        const tb = dateMode === 'created' ? b.createdAt : b.updatedAt;
        return tb - ta;
      });
    }
    return map;
  }, [dateMode, pages]);

  const calendarCells = useMemo(() => {
    const first = new Date(viewYear, viewMonth - 1, 1);
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const rawDow = first.getDay(); // 0=Sun..6=Sat
    const leadBlanks = rawDow === 0 ? 6 : rawDow - 1; // Monday first
    const total = Math.ceil((leadBlanks + daysInMonth) / 7) * 7;

    const cells: Array<{ key: string; day: number | null; count: number }> = [];
    for (let i = 0; i < total; i += 1) {
      const day = i - leadBlanks + 1;
      if (day < 1 || day > daysInMonth) {
        cells.push({ key: `blank-${i}`, day: null, count: 0 });
      } else {
        const key = `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        cells.push({ key, day, count: pagesByDate.get(key)?.length ?? 0 });
      }
    }
    return cells;
  }, [pagesByDate, viewMonth, viewYear]);

  const selectedPages = pagesByDate.get(selectedKey) ?? [];

  const stepMonth = (delta: number) => {
    let m = viewMonth + delta;
    let y = viewYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  };

  const jumpToday = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth() + 1);
    setSelectedKey(dateKeyOf(now.getTime()));
  };

  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const active = document.activeElement;
      if (!asideRef.current?.contains(active) && active !== document.body) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  return (
    <aside
      ref={asideRef}
      className="side-inspector calendar-sidebar"
      role="complementary"
      aria-labelledby="calendar-sidebar-title"
    >
      <div className="side-inspector-head">
        <span className="side-inspector-title" id="calendar-sidebar-title">
          <FluentIcon icon={CalendarLtr24Regular} size={15} /> 日历回顾
        </span>
        <button type="button" className="cal-today-btn" onClick={jumpToday}>
          今天
        </button>
        <button
          ref={closeButtonRef}
          className="icon-btn xs"
          type="button"
          title="关闭"
          aria-label="关闭日历回顾"
          onClick={onClose}
        >
          <FluentIcon icon={Dismiss24Regular} size={15} />
        </button>
      </div>

      <div className="cal-sidebar-controls">
        <div className="cal-month-nav">
          <button type="button" className="icon-btn xs" onClick={() => stepMonth(-1)} aria-label="上个月">‹</button>
          <span className="cal-month-label">{viewYear} 年 {viewMonth} 月</span>
          <button type="button" className="icon-btn xs" onClick={() => stepMonth(1)} aria-label="下个月">›</button>
        </div>
        <div className="cal-mode-switch" role="tablist" aria-label="日期筛选依据">
          <button
            type="button"
            role="tab"
            aria-selected={dateMode === 'updated'}
            className={dateMode === 'updated' ? 'is-active' : ''}
            onClick={() => setDateMode('updated')}
          >
            按修改
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={dateMode === 'created'}
            className={dateMode === 'created' ? 'is-active' : ''}
            onClick={() => setDateMode('created')}
          >
            按创建
          </button>
        </div>
      </div>

      <div className="cal-grid-wrap">
        <div className="cal-weekdays">
          {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
        <div className="cal-days-grid">
          {calendarCells.map((cell) => {
            if (cell.day === null) {
              return <span key={cell.key} className="cal-day is-blank" />;
            }
            const isToday = cell.key === todayKey;
            const isSelected = cell.key === selectedKey;
            return (
              <button
                key={cell.key}
                type="button"
                className={`cal-day ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''} ${cell.count > 0 ? 'has-notes' : ''}`}
                onClick={() => setSelectedKey(cell.key)}
                title={cell.count > 0 ? `${cell.key}：${cell.count} 篇笔记` : cell.key}
              >
                <span>{cell.day}</span>
                {cell.count > 0 && <i className="cal-day-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="cal-day-list-head">
        <span>{selectedKey}</span>
        <span className="search-count">{selectedPages.length} 篇</span>
      </div>

      <div className="cal-day-list">
        {selectedPages.length === 0 ? (
          <div className="cal-empty">这一天没有{dateMode === 'created' ? '新建' : '修改过'}的笔记</div>
        ) : (
          selectedPages.map((page) => {
            const sec = sectionById.get(page.sectionId);
            const ts = dateMode === 'created' ? page.createdAt : page.updatedAt;
            return (
              <button
                key={page.id}
                type="button"
                className={`cal-note-item ${currentPageId === page.id ? 'is-active' : ''}`}
                onClick={() => selectPage(page.id)}
              >
                <div className="cal-note-title">{page.title.trim() || '无标题页面'}</div>
                <div className="cal-note-meta">
                  {sec && (
                    <span className="cal-note-sec">
                      <i style={{ background: sec.color }} />
                      {sec.name}
                    </span>
                  )}
                  <span>{formatTimeHM(ts)}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
