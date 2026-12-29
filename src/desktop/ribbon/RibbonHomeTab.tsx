import { useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  ArrowRedo20Regular,
  ArrowUndo20Regular,
  ChevronDown12Regular,
  Code20Regular,
  Link20Regular,
  LinkDismiss16Regular,
  TagMultiple20Regular,
  TextAlignCenter20Regular,
  TextAlignLeft20Regular,
  TextAlignRight20Regular,
  TextBold20Regular,
  TextFont20Regular,
  TextIndentDecreaseLtr20Regular,
  TextIndentIncreaseLtr20Regular,
  TextItalic20Regular,
  TextStrikethrough20Regular,
  TextSubscript20Regular,
  TextSuperscript20Regular,
  TextUnderline20Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { FontSizeMenu } from '../../shared/ui/FontSizeMenu';
import { Popover } from '../../shared/ui/Popover';
import {
  BulletListIcon,
  ClearFormatIcon,
  ColorToolbarIcon,
  FormatPainterIcon,
  OrderedListIcon,
  PageLinkIcon,
  TodoListIcon,
  ToolbarIcon,
} from '../../shared/ui/ToolbarIcons';
import {
  captureFormatPaintStyle,
  exec,
  FONT_OPTIONS,
  HIGHLIGHTS,
  SWATCHES,
  toggleInlineCode,
} from '../../editor';
import { LIST_FORMATS, type ListKind } from '../../listFormatting';
import { SEMANTIC_TAGS, semanticTagHtml, toggleSemanticTagAtSelection, toggleTodoAtSelection, type SemanticTag } from '../../semanticTags';
import type { TextFormatState } from '../../textFormatting';
import type { FormatPaintStyle } from '../../types';
import {
  colorName,
  SEMANTIC_TAG_CLASSES,
  SEMANTIC_TAG_ICONS,
  STYLE_OPTIONS,
  type CmdState,
  type RibbonPanel,
} from './ribbonConstants';
import { Group, IconButton } from './RibbonPrimitives';

interface RibbonHomeTabProps {
  cmd: CmdState;
  textFormat: TextFormatState | null;
  highlightColor: string;
  currentStyleTag: string;
  listStyle: string;
  panel: RibbonPanel;
  setPanel: (panel: RibbonPanel) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  tagSummaryOpen: boolean;
  toggleTagSummary: (open?: boolean) => void;
  formatPainter: { style: FormatPaintStyle; locked: boolean } | null;
  setFormatPainter: (painter: { style: FormatPaintStyle; locked: boolean } | null) => void;
  clearFormatPainter: () => void;
  linkDraft: { url: string; text: string };
  setLinkDraft: Dispatch<SetStateAction<{ url: string; text: string }>>;
  anchorStyle: RefObject<HTMLButtonElement>;
  anchorFont: RefObject<HTMLButtonElement>;
  anchorSize: RefObject<HTMLButtonElement>;
  anchorColor: RefObject<HTMLButtonElement>;
  anchorHighlight: RefObject<HTMLButtonElement>;
  anchorBullet: RefObject<HTMLButtonElement>;
  anchorNumber: RefObject<HTMLButtonElement>;
  anchorLink: RefObject<HTMLButtonElement>;
  withSelection: (fn: () => void) => boolean;
  notify: (msg: string) => void;
  applyStyle: (tag: string) => void;
  applyFont: (fontFamily: string) => void;
  applySize: (size: number) => void;
  applyInlineTextCmd: (command: 'bold' | 'italic' | 'underline' | 'strikeThrough' | 'superscript' | 'subscript') => void;
  applyColor: (color: string) => void;
  applyHighlight: (color: string) => void;
  insertMarkupPreservingSelection: (html: string) => void;
  applyListFormat: (kind: ListKind, style?: string) => void;
  changeIndent: (delta: number) => void;
  alignContent: (align: 'left' | 'center' | 'right') => void;
  openLinkPanel: () => void;
  commitLink: () => void;
  startInternalLink: () => void;
  clearFormatting: () => void;
}

export function RibbonHomeTab({
  cmd,
  textFormat,
  highlightColor,
  currentStyleTag,
  listStyle,
  panel,
  setPanel,
  canUndo,
  canRedo,
  undo,
  redo,
  tagSummaryOpen,
  toggleTagSummary,
  formatPainter,
  setFormatPainter,
  clearFormatPainter,
  linkDraft,
  setLinkDraft,
  anchorStyle,
  anchorFont,
  anchorSize,
  anchorColor,
  anchorHighlight,
  anchorBullet,
  anchorNumber,
  anchorLink,
  withSelection,
  notify,
  applyStyle,
  applyFont,
  applySize,
  applyInlineTextCmd,
  applyColor,
  applyHighlight,
  insertMarkupPreservingSelection,
  applyListFormat,
  changeIndent,
  alignContent,
  openLinkPanel,
  commitLink,
  startInternalLink,
  clearFormatting,
}: RibbonHomeTabProps) {
  const anchorScript = useRef<HTMLButtonElement>(null);
  const anchorAlign = useRef<HTMLButtonElement>(null);
  const anchorTags = useRef<HTMLButtonElement>(null);
  const [activeTag, setActiveTag] = useState<SemanticTag>('important');

  const isTagActive = (tag: SemanticTag) =>
    tag === 'important' ? cmd.tagImportant : tag === 'issue' ? cmd.tagIssue : cmd.tagDefinition;

  const triggerSemanticTag = (tag: SemanticTag) => {
    setActiveTag(tag);
    if (!withSelection(() => {
      toggleSemanticTagAtSelection(tag, () => insertMarkupPreservingSelection(semanticTagHtml(tag)));
    })) notify('请先在内容块中放置光标');
  };

  const ActiveAlignIcon = cmd.alignCenter
    ? TextAlignCenter20Regular
    : cmd.alignRight
      ? TextAlignRight20Regular
      : TextAlignLeft20Regular;

  return (
    <>
      <Group label="历史">
        <IconButton title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
          <FluentIcon icon={ArrowUndo20Regular} size={20} />
        </IconButton>
        <IconButton title="重做 (Ctrl+Y)" disabled={!canRedo} onClick={redo}>
          <FluentIcon icon={ArrowRedo20Regular} size={20} />
        </IconButton>
      </Group>

      <Group label="样式">
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorStyle}
            type="button"
            className={`ribbon-btn wide ribbon-dropdown-btn ribbon-style-dropdown ${panel === 'style' ? 'is-active' : ''}`}
            title="段落样式"
            aria-label="段落样式"
            aria-expanded={panel === 'style'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'style' ? null : 'style')}
          >
            <span>{STYLE_OPTIONS.find((option) => option.tag === currentStyleTag)?.label ?? '正文'}</span><FluentIcon icon={ChevronDown12Regular} size={12} />
          </button>
        </div>
        {panel === 'style' && (
          <Popover anchorRef={anchorStyle} onClose={() => setPanel(null)}>
            <div className="style-popover">
              {STYLE_OPTIONS.map((option) => (
                <button
                  key={option.tag}
                  className={`popover-item style-item ${currentStyleTag === option.tag ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyStyle(option.tag)}
                >
                  <span className={`style-preview style-${option.tag}`}>{option.label}</span>
                </button>
              ))}
            </div>
          </Popover>
        )}
      </Group>

      <Group label="字体">
        <div className="ribbon-popover-wrap">
          <button ref={anchorFont} type="button" className={`ribbon-btn wide ribbon-dropdown-btn ribbon-font-dropdown ${panel === 'font' ? 'is-active' : ''}`} title="字体" aria-label="字体" aria-expanded={panel === 'font'} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanel(panel === 'font' ? null : 'font')}>
            <FluentIcon icon={TextFont20Regular} size={16} /><span className="ribbon-dropdown-value">{textFormat?.mixedFontFamily ? '混合' : textFormat?.fontFamily ?? '字体'}</span><FluentIcon icon={ChevronDown12Regular} size={12} />
          </button>
        </div>
        {panel === 'font' && <Popover anchorRef={anchorFont} onClose={() => setPanel(null)} width={204}><div className="font-popover">{FONT_OPTIONS.map((font) => <button key={font.label} className={`popover-item font-item ${textFormat?.fontFamily === font.label && !textFormat.mixedFontFamily ? 'is-selected' : ''}`} style={font.value ? { fontFamily: font.value } : undefined} onMouseDown={(e) => e.preventDefault()} onClick={() => applyFont(font.value)}>{font.label}</button>)}</div></Popover>}
        <div className="ribbon-popover-wrap">
          <button ref={anchorSize} type="button" className={`ribbon-btn wide ribbon-dropdown-btn ribbon-size-dropdown ${panel === 'size' ? 'is-active' : ''}`} title="字号" aria-label="字号" aria-expanded={panel === 'size'} onMouseDown={(e) => e.preventDefault()} onClick={() => setPanel(panel === 'size' ? null : 'size')}>
            <span className="ribbon-dropdown-value">{textFormat?.mixedFontSize ? '混合' : textFormat?.fontSize ?? '字号'}</span><FluentIcon icon={ChevronDown12Regular} size={12} />
          </button>
        </div>
        {panel === 'size' && (
          <Popover anchorRef={anchorSize} onClose={() => setPanel(null)} width={144} ariaLabel="字号">
            <FontSizeMenu currentSize={textFormat?.fontSize} mixed={textFormat?.mixedFontSize} onSelect={applySize} />
          </Popover>
        )}
        <div className="ribbon-split" />
        <IconButton active={cmd.bold} title="加粗 (Ctrl+B)" onClick={() => applyInlineTextCmd('bold')}>
          <FluentIcon icon={TextBold20Regular} size={20} />
        </IconButton>
        <IconButton active={cmd.italic} title="斜体 (Ctrl+I)" onClick={() => applyInlineTextCmd('italic')}>
          <FluentIcon icon={TextItalic20Regular} size={20} />
        </IconButton>
        <IconButton active={cmd.underline} title="下划线 (Ctrl+U)" onClick={() => applyInlineTextCmd('underline')}>
          <FluentIcon icon={TextUnderline20Regular} size={20} />
        </IconButton>
        <IconButton active={cmd.strike} title="删除线" onClick={() => applyInlineTextCmd('strikeThrough')}>
          <FluentIcon icon={TextStrikethrough20Regular} size={20} />
        </IconButton>
        <IconButton
          active={cmd.inlineCode}
          disabled={cmd.inCodeBlock}
          title="行内代码"
          onClick={() => {
            if (cmd.inCodeBlock) {
              notify('代码块内无需再使用行内代码');
              return;
            }
            if (!withSelection(() => { toggleInlineCode(); })) notify('请先在文本框中放置光标或选中文字');
          }}
        >
          <FluentIcon icon={Code20Regular} size={20} />
        </IconButton>
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorScript}
            type="button"
            className={`ribbon-btn toolbar-icon-button list-format-trigger ${panel === 'script' || cmd.sup || cmd.sub ? 'is-active' : ''}`}
            title="上标 / 下标"
            aria-label="上标或下标"
            aria-haspopup="menu"
            aria-expanded={panel === 'script'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'script' ? null : 'script')}
          >
            <FluentIcon icon={cmd.sub ? TextSubscript20Regular : TextSuperscript20Regular} size={18} />
            <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
          </button>
          {panel === 'script' && (
            <Popover anchorRef={anchorScript} onClose={() => setPanel(null)} width={168} ariaLabel="上标与下标">
              <div className="ribbon-compact-menu" role="menu">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={cmd.sup}
                  className={`popover-item ribbon-menu-item ${cmd.sup ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { applyInlineTextCmd('superscript'); setPanel(null); }}
                >
                  <FluentIcon icon={TextSuperscript20Regular} size={18} />
                  <span>上标</span>
                  <small className="ribbon-menu-kbd">Ctrl+Shift+=</small>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={cmd.sub}
                  className={`popover-item ribbon-menu-item ${cmd.sub ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { applyInlineTextCmd('subscript'); setPanel(null); }}
                >
                  <FluentIcon icon={TextSubscript20Regular} size={18} />
                  <span>下标</span>
                  <small className="ribbon-menu-kbd">Ctrl+Shift+.</small>
                </button>
              </div>
            </Popover>
          )}
        </div>

        <div className="ribbon-split" />

        <div className="ribbon-popover-wrap">
          <button
            ref={anchorColor}
            type="button"
            className="ribbon-btn toolbar-icon-button color-format-trigger"
            title="字体颜色"
            aria-label="字体颜色"
            aria-expanded={panel === 'color'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'color' ? null : 'color')}
          >
            <ColorToolbarIcon
              kind="text"
              color={
                textFormat?.mixedColor
                  ? 'linear-gradient(90deg, #2563eb 50%, #f5c518 50%)'
                  : textFormat?.isAutoColor
                    ? '#c42b1c'
                    : textFormat?.color ?? '#c42b1c'
              }
            />
            <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
          </button>
        </div>
        {panel === 'color' && (
          <Popover anchorRef={anchorColor} onClose={() => setPanel(null)} ariaLabel="字体颜色">
            <div className="swatch-popover">
              <button
                type="button"
                className={`auto-color-option ${textFormat?.isAutoColor && !textFormat.mixedColor ? 'is-selected' : ''}`}
                title="自动字体颜色（随浅色/深色主题自动适应）"
                aria-label="字体颜色：自动（跟随主题）"
                aria-pressed={Boolean(textFormat?.isAutoColor && !textFormat.mixedColor)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyColor('auto')}
              >
                <span className="auto-color-chip" aria-hidden="true" />
                <span>自动（跟随主题）</span>
              </button>
              {SWATCHES.map((color) => (
                <button
                  key={color}
                  className={`swatch ${!textFormat?.isAutoColor && textFormat?.color.toLowerCase() === color.toLowerCase() ? 'is-current' : ''}`}
                  style={{ background: color }}
                  title={colorName(color)}
                  aria-label={`字体颜色：${colorName(color)}`}
                  aria-pressed={textFormat?.color.toLowerCase() === color.toLowerCase()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyColor(color)}
                />
              ))}
              {textFormat?.color && !textFormat.isAutoColor && !SWATCHES.some((color) => color.toLowerCase() === textFormat.color.toLowerCase()) && (
                <button
                  className="swatch is-current custom-current-swatch"
                  style={{ background: textFormat.color }}
                  title={`当前颜色 ${textFormat.color}`}
                  aria-label={`当前字体颜色 ${textFormat.color}`}
                  aria-pressed
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPanel(null)}
                />
              )}
              <label className="custom-color-option">
                <span className="custom-color-current" style={{ background: textFormat?.color ?? '#C42B1C' }} aria-hidden="true" />
                <span>自定义颜色{textFormat?.color ? `（当前 ${textFormat.color}）` : ''}</span>
                <input aria-label="自定义字体颜色" type="color" value={textFormat?.color ?? '#C42B1C'} onChange={(event) => applyColor(event.target.value)} />
              </label>
            </div>
          </Popover>
        )}

        <div className="ribbon-popover-wrap">
          <button
            ref={anchorHighlight}
            type="button"
            className="ribbon-btn toolbar-icon-button color-format-trigger"
            title="荧光笔高亮 (Ctrl+Shift+H)"
            aria-label="荧光笔高亮"
            aria-expanded={panel === 'highlight'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'highlight' ? null : 'highlight')}
          >
            <ColorToolbarIcon kind="highlight" color={highlightColor === 'transparent' ? '#eab308' : highlightColor} />
            <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
          </button>
        </div>
        {panel === 'highlight' && (
          <Popover anchorRef={anchorHighlight} onClose={() => setPanel(null)} ariaLabel="荧光笔高亮">
            <div className="swatch-popover">
              {HIGHLIGHTS.map((color) => (
                <button
                  key={color}
                  className={`swatch ${color !== 'transparent' && color.toLowerCase() === highlightColor.toLowerCase() ? 'is-current' : ''}`}
                  style={{
                    background:
                      color === 'transparent'
                        ? 'repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 50% / 8px 8px'
                        : color,
                  }}
                  title={colorName(color)}
                  aria-label={`高亮：${colorName(color)}`}
                  aria-pressed={color !== 'transparent' && color.toLowerCase() === highlightColor.toLowerCase()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyHighlight(color)}
                />
              ))}
            </div>
          </Popover>
        )}
      </Group>

      <Group label="段落">
        <IconButton
          compact
          active={cmd.todo}
          title="待办事项（再次点击取消）"
          ariaLabel="待办事项"
          onClick={() => {
            if (!withSelection(() => {
              toggleTodoAtSelection(() => insertMarkupPreservingSelection('<span class="todo" data-checked="false"></span>&#8203;'));
            })) notify('请先在内容块中放置光标');
          }}
        >
          <ToolbarIcon icon={TodoListIcon} className="toolbar-icon--todo" />
        </IconButton>
        {(['ul', 'ol'] as const).map((kind) => {
          const label = kind === 'ul' ? '项目符号' : '编号列表';
          const anchor = kind === 'ul' ? anchorBullet : anchorNumber;
          const Preview = kind;
          return (
            <div key={kind} className="ribbon-popover-wrap">
              <button ref={anchor} type="button" className="ribbon-btn toolbar-icon-button list-format-trigger"
                title={label} aria-label={label} aria-expanded={panel === kind} data-format-active={cmd[kind]}
                onMouseDown={(e) => e.preventDefault()} onClick={() => setPanel(panel === kind ? null : kind)}>
                <ToolbarIcon icon={kind === 'ul' ? BulletListIcon : OrderedListIcon} />
                <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
              </button>
              {panel === kind && (
                <Popover anchorRef={anchor} onClose={() => setPanel(null)} width={244}>
                  <div className="list-format-options" role="group" aria-label={`${label}格式`}>
                    {LIST_FORMATS[kind].map(({ value, label: name }) => (
                      <button type="button" key={value} className="popover-item list-format-option" aria-pressed={cmd[kind] && listStyle === value}
                        onMouseDown={(e) => e.preventDefault()} onClick={() => applyListFormat(kind, value)}>
                        <Preview className="list-format-preview" style={{ listStyleType: value }} aria-hidden="true"><li /><li /><li /></Preview>
                        <span>{name}</span>
                      </button>
                    ))}
                    <button type="button" className="popover-item list-format-option list-format-remove" disabled={!cmd[kind]}
                      onMouseDown={(e) => e.preventDefault()} onClick={() => applyListFormat(kind)}>取消列表</button>
                  </div>
                </Popover>
              )}
            </div>
          );
        })}
        <IconButton compact title="减少缩进" onClick={() => withSelection(() => changeIndent(-40))}>
          <ToolbarIcon icon={TextIndentDecreaseLtr20Regular} />
        </IconButton>
        <IconButton compact title="增加缩进" onClick={() => withSelection(() => changeIndent(40))}>
          <ToolbarIcon icon={TextIndentIncreaseLtr20Regular} />
        </IconButton>
        <span className="toolbar-icon-divider" aria-hidden="true" />
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorAlign}
            type="button"
            className={`ribbon-btn toolbar-icon-button list-format-trigger ${panel === 'align' || cmd.alignCenter || cmd.alignRight ? 'is-active' : ''}`}
            title="对齐方式（左对齐 / 居中 / 右对齐）"
            aria-label="对齐方式"
            aria-haspopup="menu"
            aria-expanded={panel === 'align'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'align' ? null : 'align')}
          >
            <ToolbarIcon icon={ActiveAlignIcon} />
            <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
          </button>
          {panel === 'align' && (
            <Popover anchorRef={anchorAlign} onClose={() => setPanel(null)} width={144} ariaLabel="对齐方式">
              <div className="ribbon-compact-menu" role="menu">
                {(
                  [
                    ['left', '左对齐', TextAlignLeft20Regular, cmd.alignLeft],
                    ['center', '居中', TextAlignCenter20Regular, cmd.alignCenter],
                    ['right', '右对齐', TextAlignRight20Regular, cmd.alignRight],
                  ] as const
                ).map(([dir, label, AlignIcon, isCurrent]) => (
                  <button
                    key={dir}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isCurrent}
                    className={`popover-item ribbon-menu-item ${isCurrent ? 'is-selected' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { alignContent(dir); setPanel(null); }}
                  >
                    <FluentIcon icon={AlignIcon} size={18} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </Popover>
          )}
        </div>
      </Group>

      <Group label="语义标签">
        <div className="ribbon-popover-wrap">
          <div className={`ribbon-split-btn ${isTagActive(activeTag) || tagSummaryOpen || panel === 'tags' ? 'is-active' : ''}`}>
            <button
              type="button"
              className="ribbon-split-main"
              title={`${SEMANTIC_TAGS[activeTag].label}标签（一键切换，右侧箭头可更换或查找全部标记）`}
              aria-label={`${SEMANTIC_TAGS[activeTag].label}标签`}
              aria-pressed={isTagActive(activeTag)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => triggerSemanticTag(activeTag)}
            >
              <ToolbarIcon icon={SEMANTIC_TAG_ICONS[activeTag]} className={SEMANTIC_TAG_CLASSES[activeTag]} />
              <span className="ribbon-label-keep">{SEMANTIC_TAGS[activeTag].label}</span>
            </button>
            <button
              ref={anchorTags}
              type="button"
              className="ribbon-split-caret"
              title="选择语义标签或查找全部标记"
              aria-label="展开语义标签菜单"
              aria-haspopup="menu"
              aria-expanded={panel === 'tags'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPanel(panel === 'tags' ? null : 'tags')}
            >
              <FluentIcon icon={ChevronDown12Regular} size={10} />
            </button>
          </div>
          {panel === 'tags' && (
            <Popover anchorRef={anchorTags} onClose={() => setPanel(null)} width={186} ariaLabel="语义标签">
              <div className="ribbon-compact-menu" role="menu">
                {(Object.keys(SEMANTIC_TAGS) as SemanticTag[]).map((tag) => {
                  const isActive = isTagActive(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={isActive}
                      className={`popover-item ribbon-menu-item ${isActive ? 'is-selected' : ''}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        triggerSemanticTag(tag);
                        setPanel(null);
                      }}
                    >
                      <ToolbarIcon icon={SEMANTIC_TAG_ICONS[tag]} className={SEMANTIC_TAG_CLASSES[tag]} />
                      <span>{SEMANTIC_TAGS[tag].label}</span>
                    </button>
                  );
                })}
                <div className="menu-sep" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={tagSummaryOpen}
                  className={`popover-item ribbon-menu-item ${tagSummaryOpen ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    toggleTagSummary();
                    setPanel(null);
                  }}
                >
                  <ToolbarIcon icon={TagMultiple20Regular} />
                  <span>查找全部标记</span>
                </button>
              </div>
            </Popover>
          )}
        </div>
      </Group>

      <Group label="链接">
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorLink}
            type="button"
            className={`ribbon-btn toolbar-icon-button list-format-trigger ${panel === 'linkMenu' || panel === 'link' ? 'is-active' : ''}`}
            title="插入外部链接或链接到页面"
            aria-label="插入链接"
            aria-haspopup="menu"
            aria-expanded={panel === 'linkMenu' || panel === 'link'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'linkMenu' || panel === 'link' ? null : 'linkMenu')}
          >
            <FluentIcon icon={Link20Regular} size={18} />
            <FluentIcon icon={ChevronDown12Regular} className="list-format-chevron" size={10} />
          </button>
          {panel === 'linkMenu' && (
            <Popover anchorRef={anchorLink} onClose={() => setPanel(null)} width={196} ariaLabel="插入链接">
              <div className="ribbon-compact-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="popover-item ribbon-menu-item"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={openLinkPanel}
                >
                  <FluentIcon icon={Link20Regular} size={18} />
                  <span>外部链接 / 网址</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="popover-item ribbon-menu-item"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPanel(null);
                    startInternalLink();
                  }}
                >
                  <PageLinkIcon />
                  <span>链接到页面</span>
                  <small className="ribbon-menu-kbd">Ctrl+Shift+K</small>
                </button>
              </div>
            </Popover>
          )}
        </div>
        {panel === 'link' && (
          <Popover anchorRef={anchorLink} onClose={() => setPanel(null)}>
            <div className="link-popover">
              <label className="link-field">
                <span>地址</span>
                <input
                  autoFocus
                  value={linkDraft.url}
                  placeholder="https://example.com"
                  onChange={(e) => setLinkDraft((d) => ({ ...d, url: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitLink();
                    if (e.key === 'Escape') setPanel(null);
                  }}
                />
              </label>
              <label className="link-field">
                <span>文字</span>
                <input
                  value={linkDraft.text}
                  placeholder="留空则显示网址"
                  onChange={(e) => setLinkDraft((d) => ({ ...d, text: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitLink();
                    if (e.key === 'Escape') setPanel(null);
                  }}
                />
              </label>
              <div className="link-actions">
                <button className="btn compact" onMouseDown={(e) => e.preventDefault()} onClick={commitLink}>
                  插入
                </button>
                <button
                  className="btn compact ghost"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    withSelection(() => exec('unlink'));
                    setPanel(null);
                  }}
                >
                  <FluentIcon icon={LinkDismiss16Regular} size={14} /> 移除
                </button>
              </div>
            </div>
          </Popover>
        )}
      </Group>

      <Group label="清除">
        <IconButton
          compact
          active={Boolean(formatPainter)}
          title="格式刷（单击单次使用，双击锁定持续使用）"
          onClick={() => {
            if (formatPainter) { clearFormatPainter(); return; }
            withSelection(() => {
              const style = captureFormatPaintStyle();
              if (!style) { notify('请先将光标放在带有样式的文字上'); return; }
              setFormatPainter({ style, locked: false });
              notify('已复制格式，请拖动选中目标文字');
            });
          }}
          onDoubleClick={() => {
            withSelection(() => {
              const style = captureFormatPaintStyle();
              if (!style) { notify('请先将光标放在带有样式的文字上'); return; }
              setFormatPainter({ style, locked: true });
              notify('已锁定格式刷（可连续刷取，按 Esc 退出）');
            });
          }}
        >
          <FormatPainterIcon />
        </IconButton>
        <IconButton compact title="清除格式" onClick={clearFormatting}>
          <ClearFormatIcon />
        </IconButton>
      </Group>
    </>
  );
}
