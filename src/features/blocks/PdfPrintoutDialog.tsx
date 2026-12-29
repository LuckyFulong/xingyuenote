import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import {
  expandPdfPagesToCanvas,
  getPdfPageCount,
  loadPdfAssetBase64,
  PDF_PRINTOUT_MAX_BATCH,
} from './pdfPrintout';

export interface PdfPrintoutTarget {
  assetId: string;
  fileName: string;
  pageId: string;
  anchorX: number;
  anchorY: number;
}

export function PdfPrintoutDialog({
  target,
  onClose,
}: {
  target: PdfPrintoutTarget;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [base64Pdf, setBase64Pdf] = useState<string>('');
  const [totalPages, setTotalPages] = useState<number>(0);
  const [startPage, setStartPage] = useState<number>(1);
  const [endPage, setEndPage] = useState<number>(1);
  const [maxWidth, setMaxWidth] = useState<number>(1080);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const b64 = await loadPdfAssetBase64(target.assetId);
        const count = await getPdfPageCount(b64);
        if (!alive) return;
        setBase64Pdf(b64);
        setTotalPages(count);
        setStartPage(1);
        setEndPage(Math.min(count, 15));
      } catch (err) {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [target.assetId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !rendering) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, rendering]);

  const clampedStart = Math.max(1, Math.min(totalPages || 1, startPage));
  const clampedEnd = Math.max(clampedStart, Math.min(totalPages || 1, endPage));
  const pageSpan = totalPages > 0 ? clampedEnd - clampedStart + 1 : 0;
  const exceedsBatch = pageSpan > PDF_PRINTOUT_MAX_BATCH;

  const handleConfirm = async () => {
    if (rendering || loading || totalPages <= 0 || exceedsBatch) return;
    setRendering(true);
    setError(null);
    try {
      const count = await expandPdfPagesToCanvas({
        ...target,
        startPage: clampedStart,
        endPage: clampedEnd,
        maxWidth,
        base64Pdf,
      });
      const inMobileShell = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));
      useStore.getState().notify(
        inMobileShell
          ? `已展开「${target.fileName}」第 ${clampedStart}${clampedEnd > clampedStart ? `–${clampedEnd}` : ''} 页（共 ${count} 页）`
          : `已展开「${target.fileName}」第 ${clampedStart}${clampedEnd > clampedStart ? `–${clampedEnd}` : ''} 页（共 ${count} 页，可 Ctrl+Z 一键撤销）`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRendering(false);
    }
  };

  const isMobile = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));
  return createPortal(
    <div className={`overlay${isMobile ? ' is-mobile-sheet-overlay' : ''}`} onMouseDown={() => { if (!rendering) onClose(); }}>
      <div
        className={`pdf-printout-dialog fluent-dialog${isMobile ? ' is-mobile-sheet' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="展开 PDF 到页面"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="pdf-printout-head">
          <h3>展开 PDF 到页面</h3>
          <button
            type="button"
            className="icon-btn xs"
            disabled={rendering}
            onClick={onClose}
            aria-label="关闭"
          >
            <FluentIcon icon={Dismiss24Regular} size={15} />
          </button>
        </div>

        <div className="pdf-printout-file" title={target.fileName}>
          {target.fileName}
          {totalPages > 0 ? ` · 共 ${totalPages} 页` : ''}
        </div>

        {loading ? (
          <div className="pdf-printout-hint">正在读取 PDF 页数…</div>
        ) : error && totalPages === 0 ? (
          <div className="pdf-printout-hint" style={{ color: '#dc2626' }}>{error}</div>
        ) : (
          <>
            <div className="pdf-printout-row">
              <span>展开页码范围</span>
              <div className="pdf-printout-range">
                <span>第</span>
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={startPage}
                  disabled={rendering}
                  onChange={(e) => setStartPage(Number(e.target.value) || 1)}
                  aria-label="起始页"
                />
                <span>至</span>
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={endPage}
                  disabled={rendering}
                  onChange={(e) => setEndPage(Number(e.target.value) || 1)}
                  aria-label="结束页"
                />
                <span>页</span>
              </div>
            </div>

            <div className="pdf-printout-row">
              <span>清晰度</span>
              <div className="pdf-printout-quality">
                <button
                  type="button"
                  disabled={rendering}
                  className={maxWidth === 1080 ? 'is-active' : ''}
                  onClick={() => setMaxWidth(1080)}
                >
                  标准 (1080px)
                </button>
                <button
                  type="button"
                  disabled={rendering}
                  className={maxWidth === 1500 ? 'is-active' : ''}
                  onClick={() => setMaxWidth(1500)}
                >
                  高清 (1500px)
                </button>
              </div>
            </div>

            <div className="pdf-printout-hint">
              {exceedsBatch ? (
                <span style={{ color: '#dc2626' }}>
                  单次最多展开 {PDF_PRINTOUT_MAX_BATCH} 页（当前选择了 {pageSpan} 页），请缩小页码范围后分批展开。
                </span>
              ) : (
                <>
                  将在附件下方依次插入 {pageSpan} 张高清页面图片，支持手写批注、OCR 搜索与双击放大。
                </>
              )}
            </div>

            {error && (
              <div className="pdf-printout-hint" style={{ color: '#dc2626' }}>{error}</div>
            )}
          </>
        )}

        <div className="pdf-printout-actions">
          <button
            type="button"
            className="btn"
            disabled={rendering}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={loading || rendering || totalPages <= 0 || exceedsBatch}
            onClick={() => { void handleConfirm(); }}
          >
            {rendering ? `正在渲染第 ${clampedStart}–${clampedEnd} 页…` : `展开到页面 (${pageSpan} 页)`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
