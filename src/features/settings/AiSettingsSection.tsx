import { useEffect, useMemo, useState } from 'react';
import { AppSelect } from '../../shared/ui/AppSelect';
import { isTauriRuntime, tauriInvoke } from '../../platform';
import { useStore } from '../../store';
import {
  AI_PROVIDER_PRESETS,
  DEFAULT_AI_THINKING,
  isAiConfigured,
  loadAiApiKey,
  loadAiConfig,
  saveAiApiKey,
  saveAiConfig,
} from '../ai/config';
import { buildMcpClientConfigJson, type McpServerStatus } from '../ai/mcpBridge';
import { fetchAiModels } from '../ai/provider';
import type { AiProviderConfig, AiThinkingEffort } from '../ai/types';

const EFFORT_OPTIONS: { value: AiThinkingEffort; label: string }[] = [
  { value: 'low', label: '低（响应更快）' },
  { value: 'medium', label: '中（均衡）' },
  { value: 'high', label: '高（深度推理）' },
];

export function AiSettingsSection() {
  const notify = useStore((s) => s.notify);
  const [config, setConfig] = useState<AiProviderConfig>(() => loadAiConfig());
  const [apiKey, setApiKey] = useState<string>(() => loadAiApiKey());
  const [showKey, setShowKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [modelFilter, setModelFilter] = useState('');
  const [manualModel, setManualModel] = useState('');
  const [showAllModels, setShowAllModels] = useState(false);

  // Local MCP Server state (Desktop Tauri only)
  const isDesktop = isTauriRuntime();
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [showMcpToken, setShowMcpToken] = useState(false);

  useEffect(() => {
    if (!isDesktop) return;
    void tauriInvoke<McpServerStatus>('get_mcp_server_status')
      .then(setMcpStatus)
      .catch(() => {});
  }, [isDesktop]);

  const updateMcpConfig = async (enabled: boolean, allowWrite: boolean) => {
    if (!isDesktop || mcpBusy) return;
    setMcpBusy(true);
    try {
      const next = await tauriInvoke<McpServerStatus>('set_mcp_server_config', {
        enabled,
        allowWrite,
      });
      setMcpStatus(next);
      if (enabled && next.running && next.endpoint) {
        notify(`本地 MCP 服务已启动（${next.endpoint}）`);
      } else if (!enabled) {
        notify('已关闭本地 MCP 服务');
      } else if (next.lastError) {
        notify(next.lastError);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '更新 MCP 服务状态失败');
    } finally {
      setMcpBusy(false);
    }
  };

  const handleRotateMcpToken = async () => {
    if (!isDesktop || mcpBusy) return;
    setMcpBusy(true);
    try {
      const next = await tauriInvoke<McpServerStatus>('rotate_mcp_token');
      setMcpStatus(next);
      notify('已重置 MCP 访问令牌，请同步更新外部 AI 工具里的配置');
    } catch (err) {
      notify(err instanceof Error ? err.message : '重置令牌失败');
    } finally {
      setMcpBusy(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`已复制${label}`);
    } catch {
      notify(`复制${label}失败，请手动选中复制`);
    }
  };

  const selectedPreset = AI_PROVIDER_PRESETS.find((p) => p.id === config.id) ?? AI_PROVIDER_PRESETS[AI_PROVIDER_PRESETS.length - 1];
  const configured = isAiConfigured(config, apiKey);
  const selectedModels = useMemo(() => {
    const list = config.models ?? [];
    if (config.model && !list.includes(config.model)) return [config.model, ...list];
    return list;
  }, [config.model, config.models]);

  const availableModels = useMemo(() => {
    const set = new Set<string>([...(config.availableModels ?? []), ...selectedModels]);
    return Array.from(set);
  }, [config.availableModels, selectedModels]);

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return availableModels;
    return availableModels.filter((id) => id.toLowerCase().includes(q));
  }, [availableModels, modelFilter]);

  const thinking = config.thinking ?? DEFAULT_AI_THINKING;

  const handlePresetChange = (presetId: string) => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setFetchError(null);
    setModelFilter('');
    setConfig((prev) => {
      const nextModel = preset.id === 'custom' ? prev.model : preset.model;
      return {
        ...prev,
        id: preset.id,
        label: preset.label,
        kind: preset.kind,
        baseUrl: preset.id === 'custom' ? prev.baseUrl : preset.baseUrl,
        model: nextModel,
        models: nextModel ? [nextModel] : [],
        availableModels: [],
      };
    });
  };

  const handleFetchModels = async () => {
    if (!config.baseUrl.trim()) {
      setFetchError('请先填写 API Base URL');
      return;
    }
    setFetchingModels(true);
    setFetchError(null);
    try {
      const fetched = await fetchAiModels({
        baseUrl: config.baseUrl,
        apiKey,
        kind: config.kind,
      });
      setConfig((prev) => {
        const currentSelected = (prev.models ?? []).filter(Boolean);
        const nextActive = prev.model.trim() || fetched[0] || '';
        const nextSelected = currentSelected.length > 0
          ? (nextActive && !currentSelected.includes(nextActive) ? [nextActive, ...currentSelected] : currentSelected)
          : (nextActive ? [nextActive] : []);
        return {
          ...prev,
          model: nextActive,
          models: nextSelected,
          availableModels: fetched,
        };
      });
      notify(`已获取 ${fetched.length} 个可用模型`);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : '获取模型列表失败');
    } finally {
      setFetchingModels(false);
    }
  };

  const toggleModelSelection = (modelId: string) => {
    setConfig((prev) => {
      const list = prev.models ?? (prev.model ? [prev.model] : []);
      const exists = list.includes(modelId);
      const nextList = exists ? list.filter((m) => m !== modelId) : [...list, modelId];
      const nextActive = exists
        ? (prev.model === modelId ? (nextList[0] ?? '') : prev.model)
        : (prev.model || modelId);
      return {
        ...prev,
        model: nextActive,
        models: nextList,
      };
    });
  };

  const setActiveModel = (modelId: string) => {
    setConfig((prev) => {
      const list = prev.models ?? [];
      const nextList = list.includes(modelId) ? list : [modelId, ...list];
      return {
        ...prev,
        model: modelId,
        models: nextList,
      };
    });
  };

  const handleAddManualModel = () => {
    const id = manualModel.trim();
    if (!id) return;
    setConfig((prev) => {
      const list = prev.models ?? [];
      const nextModels = list.includes(id) ? list : [...list, id];
      const avail = prev.availableModels ?? [];
      const nextAvail = avail.includes(id) ? avail : [...avail, id];
      return {
        ...prev,
        model: prev.model || id,
        models: nextModels,
        availableModels: nextAvail,
      };
    });
    setManualModel('');
  };

  const handleSelectAllFiltered = () => {
    if (!filteredModels.length) return;
    setConfig((prev) => {
      const merged = Array.from(new Set([...(prev.models ?? []), ...filteredModels]));
      return {
        ...prev,
        model: prev.model || merged[0] || '',
        models: merged,
      };
    });
  };

  const handleClearSelectedModels = () => {
    setConfig((prev) => ({
      ...prev,
      model: '',
      models: [],
    }));
  };

  const handleSave = () => {
    const saved = saveAiConfig({ ...config, enabled: true });
    saveAiApiKey(apiKey);
    setConfig(saved);
    notify(isAiConfigured(saved, apiKey) ? 'AI 助手配置已保存（仅本机存储）' : '已保存配置，请补全必填项');
  };

  const handleClearKey = () => {
    saveAiApiKey('');
    setApiKey('');
    notify('已清除本机 API Key');
  };

  const inputStyle = {
    minHeight: 32,
    padding: '5px 8px',
    borderRadius: 6,
    border: '1px solid var(--stroke-strong)',
    background: 'var(--paper)',
    color: 'var(--text)',
    fontSize: 13,
  } as const;

  return (
    <section className="setting-section">
      <h3>AI 助手（BYOK）</h3>
      <p className="setting-note">
        支持兼容 OpenAI 协议的模型（DeepSeek、通义千问、OpenAI 或本地 Ollama）。API Key 仅保存在本机隔离存储中，<strong>不会进入备份导出或云同步</strong>；未解锁的加密页面与分节不会被 AI 检索或读取。
      </p>

      <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          <span>服务预设</span>
          <AppSelect
            aria-label="服务预设"
            value={config.id}
            onChange={(event) => handlePresetChange(event.target.value)}
            style={inputStyle}
          >
            {AI_PROVIDER_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </AppSelect>
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          <span>API Base URL</span>
          <input
            type="url"
            value={config.baseUrl}
            onChange={(event) => setConfig((prev) => ({ ...prev, baseUrl: event.target.value }))}
            placeholder="例如：https://api.deepseek.com/v1"
            style={inputStyle}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          <span>API Key{selectedPreset.requiresKey ? '（必填）' : '（本地 Ollama 可留空）'}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={selectedPreset.requiresKey ? 'sk-...' : '可选'}
              autoComplete="off"
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="button" className="btn" onClick={() => setShowKey((prev) => !prev)}>
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span>可用模型（支持多选，点击已选标签可设为默认）</span>
            <button
              type="button"
              className="btn"
              disabled={fetchingModels || !config.baseUrl.trim()}
              onClick={() => void handleFetchModels()}
            >
              {fetchingModels ? '获取中…' : '获取模型列表'}
            </button>
          </div>

          {fetchError && (
            <div style={{ fontSize: 12, color: '#c42b1c' }} role="alert">
              {fetchError}
            </div>
          )}

          {selectedModels.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }} aria-label="已选模型">
              {selectedModels.map((id) => {
                const isDefault = id === config.model;
                return (
                  <span
                    key={id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 8px',
                      borderRadius: 999,
                      fontSize: 12,
                      border: `1px solid ${isDefault ? 'var(--accent)' : 'var(--stroke-strong)'}`,
                      background: isDefault ? 'var(--block-accent, rgba(15, 108, 189, 0.12))' : 'var(--paper)',
                      color: isDefault ? 'var(--accent-ink)' : 'var(--text)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveModel(id)}
                      title={isDefault ? '当前默认模型' : '点击设为默认模型'}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        font: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      {id}{isDefault ? '（默认）' : ''}
                    </button>
                    <button
                      type="button"
                      aria-label={`移除模型 ${id}`}
                      onClick={() => toggleModelSelection(id)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--text-secondary)',
                        cursor: 'pointer',
                        padding: '0 2px',
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={manualModel}
              onChange={(event) => setManualModel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddManualModel();
                }
              }}
              placeholder="手动添加模型名（如 deepseek-reasoner / qwen3-235b）"
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="button" className="btn" onClick={handleAddManualModel} disabled={!manualModel.trim()}>
              添加
            </button>
          </div>

          {availableModels.length > 0 && (
            <div
              style={{
                border: '1px solid var(--stroke-strong)',
                borderRadius: 8,
                background: 'var(--paper)',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {availableModels.length > 6 && (
                  <input
                    type="search"
                    value={modelFilter}
                    onChange={(event) => setModelFilter(event.target.value)}
                    placeholder={`筛选模型（共 ${availableModels.length} 个）`}
                    style={{ ...inputStyle, flex: 1, minWidth: 140, padding: '4px 8px', fontSize: 12 }}
                  />
                )}
                <button type="button" className="btn" style={{ fontSize: 12, padding: '3px 8px' }} onClick={handleSelectAllFiltered}>
                  全选当前
                </button>
                {selectedModels.length > 0 && (
                  <button type="button" className="btn" style={{ fontSize: 12, padding: '3px 8px' }} onClick={handleClearSelectedModels}>
                    清空已选
                  </button>
                )}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                  gap: 4,
                }}
              >
                {(showAllModels || modelFilter.trim() ? filteredModels : filteredModels.slice(0, 24)).map((id) => {
                  const checked = selectedModels.includes(id);
                  return (
                    <label
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        padding: '3px 4px',
                        borderRadius: 4,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModelSelection(id)}
                      />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={id}>
                        {id}
                      </span>
                    </label>
                  );
                })}
                {filteredModels.length === 0 && (
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)', padding: 4 }}>无匹配模型</span>
                )}
              </div>
              {!modelFilter.trim() && filteredModels.length > 24 && (
                <button
                  type="button"
                  className="btn compact"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setShowAllModels((prev) => !prev)}
                >
                  {showAllModels ? '收起模型列表' : `展开全部 ${filteredModels.length} 个模型`}
                </button>
              )}
            </div>
          )}
        </div>

        <div
          style={{
            border: '1px solid var(--stroke)',
            borderRadius: 8,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 13,
          }}
        >
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={thinking.enabled}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  thinking: {
                    ...(prev.thinking ?? DEFAULT_AI_THINKING),
                    enabled: event.target.checked,
                  },
                }))
              }
            />
            <span>启用模型思考模式（Reasoning / Thinking）</span>
          </label>

          {thinking.enabled && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5, flex: '1 1 160px' }}>
                <span>思考深度（Effort）</span>
                <AppSelect
                  aria-label="思考深度"
                  value={thinking.effort}
                  onChange={(event) =>
                    setConfig((prev) => ({
                      ...prev,
                      thinking: {
                        ...(prev.thinking ?? DEFAULT_AI_THINKING),
                        enabled: true,
                        effort: event.target.value as AiThinkingEffort,
                      },
                    }))
                  }
                  style={inputStyle}
                >
                  {EFFORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </AppSelect>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5, flex: '1 1 160px' }}>
                <span>思考预算 Token（可选）</span>
                <input
                  type="number"
                  min={256}
                  step={256}
                  value={thinking.budgetTokens ?? ''}
                  onChange={(event) => {
                    const num = Number(event.target.value);
                    setConfig((prev) => ({
                      ...prev,
                      thinking: {
                        ...(prev.thinking ?? DEFAULT_AI_THINKING),
                        enabled: true,
                        budgetTokens: Number.isFinite(num) && num > 0 ? Math.floor(num) : undefined,
                      },
                    }));
                  }}
                  placeholder="例如：4096（通义千问等生效）"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          <p className="setting-note" style={{ margin: 0, fontSize: 12 }}>
            开启后，OpenAI / DeepSeek / 兼容接口会自动透传 <code>reasoning_effort</code>，通义千问透传 <code>enable_thinking</code> 与思考预算；若模型返回思考过程，回答上方会折叠展示。
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" onClick={handleSave}>
            保存 AI 配置
          </button>
          {apiKey && (
            <button type="button" className="btn" onClick={handleClearKey}>
              清除 Key
            </button>
          )}
          <span style={{ fontSize: 12, color: configured ? 'var(--accent-ink)' : 'var(--text-secondary)' }}>
            {configured ? `状态：已就绪（已选 ${selectedModels.length} 个模型）` : '状态：待配置'}
          </span>
        </div>
      </div>

      {isDesktop && (
        <div
          style={{
            marginTop: 18,
            padding: 14,
            borderRadius: 10,
            border: '1px solid var(--stroke)',
            background: 'var(--bg-panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <h4 style={{ margin: 0, fontSize: 14, fontWeight: 620 }}>本地 MCP 通道（外部 AI 工具接入）</h4>
              <p className="setting-note" style={{ margin: '4px 0 0', fontSize: 12 }}>
                开启后，Antigravity、Cursor、Cherry Studio、VS Code 等支持 Streamable HTTP MCP 的外部 AI 工具可直接检索、阅读并整理你的星月笔记（仅本机 <code>127.0.0.1</code> 可访问，需 Bearer Token 鉴权）。
              </p>
            </div>
            <span
              style={{
                fontSize: 12,
                padding: '3px 9px',
                borderRadius: 999,
                background: mcpStatus?.running ? 'color-mix(in srgb, #107c10 14%, transparent)' : 'var(--hover)',
                color: mcpStatus?.running ? '#107c10' : 'var(--text-secondary)',
                fontWeight: 600,
              }}
            >
              {mcpStatus?.running ? `运行中 · 端口 ${mcpStatus.port}` : '已关闭'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 550 }}>启用本地 MCP 服务</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                默认关闭；仅在桌面端运行时监听本机回环地址，关闭后立即停止端口监听
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(mcpStatus?.enabled)}
              aria-label="启用本地 MCP 服务"
              className={`switch ${mcpStatus?.enabled ? 'is-on' : ''}`}
              disabled={mcpBusy || !mcpStatus}
              onClick={() => void updateMcpConfig(!mcpStatus?.enabled, Boolean(mcpStatus?.allowWrite))}
            >
              <span className="switch-knob" />
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 550 }}>允许外部 AI 整理结构与新建笔记</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                关闭时为「仅只读检索（5 个只读工具）」；开启后开放分节/页面重命名、排序、父子层级、打标、建页与追加（加密分区始终强制屏蔽，且绝不提供永久删除）
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(mcpStatus?.allowWrite)}
              aria-label="允许外部 AI 整理结构与新建笔记"
              className={`switch ${mcpStatus?.allowWrite ? 'is-on' : ''}`}
              disabled={mcpBusy || !mcpStatus}
              onClick={() => void updateMcpConfig(Boolean(mcpStatus?.enabled), !mcpStatus?.allowWrite)}
            >
              <span className="switch-knob" />
            </button>
          </div>

          {mcpStatus?.lastError && (
            <p className="setting-note" style={{ margin: 0, color: '#c42b1c', fontSize: 12 }}>
              {mcpStatus.lastError}
            </p>
          )}

          {mcpStatus && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4, borderTop: '1px solid var(--stroke)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5 }}>
                <span style={{ color: 'var(--text-secondary)' }}>服务地址：</span>
                <code>{mcpStatus.endpoint ?? 'http://127.0.0.1:27225/mcp'}</code>
                {mcpStatus.lastToolName && (
                  <span style={{ color: 'var(--text-tertiary)', marginLeft: 'auto', fontSize: 11.5 }}>
                    最近调用：{mcpStatus.lastToolName}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type={showMcpToken ? 'text' : 'password'}
                  readOnly
                  value={mcpStatus.token}
                  aria-label="MCP 访问令牌"
                  style={{ ...inputStyle, flex: '1 1 220px', fontFamily: 'Consolas, monospace', fontSize: 12 }}
                />
                <button type="button" className="btn compact" onClick={() => setShowMcpToken((v) => !v)}>
                  {showMcpToken ? '隐藏令牌' : '显示令牌'}
                </button>
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => void copyText(mcpStatus.token, ' MCP 令牌')}
                >
                  复制令牌
                </button>
                <button
                  type="button"
                  className="btn compact"
                  disabled={mcpBusy}
                  onClick={() => void handleRotateMcpToken()}
                >
                  重置令牌
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn primary compact"
                  onClick={() =>
                    void copyText(
                      buildMcpClientConfigJson(mcpStatus.endpoint ?? 'http://127.0.0.1:27225/mcp', mcpStatus.token),
                      ' MCP 客户端配置 JSON',
                    )
                  }
                >
                  一键复制 MCP 配置 JSON
                </button>
                <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  直接粘贴到 Antigravity / Cursor / Cherry Studio / VS Code 的 MCP 配置中即可连接
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
