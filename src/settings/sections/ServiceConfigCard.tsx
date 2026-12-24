import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ConfigView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { serviceChanges, validServiceAddress } from './serviceSettings';
import { SERVICE_PRESETS, chatCompletionsUrl, matchPreset } from './servicePresets';

interface Props {
  cfg: ConfigView;
  busy: boolean;
  onChanged: () => Promise<void>;
  onDirty: (dirty: boolean) => void;
}

/**
 * AI 服务商与接口配置：
 * - 默认只需选服务商（自动填好接口地址与模型名），手填地址/模型收进折叠区。
 * - 明确展示协议（OpenAI 兼容 Chat Completions）、完整请求 URL 与 Bearer 鉴权方式。
 */
export function ServiceConfigCard({ cfg, busy, onChanged, onDirty }: Props) {
  const [baseUrl, setAddress] = useState(cfg.advanced.baseUrl);
  const [modelName, setName] = useState(cfg.advanced.model);
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const [error, setError] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const { dirty, patch } = serviceChanges(cfg.advanced, baseUrl, modelName);
  const activePreset = matchPreset(cfg.advanced.baseUrl, cfg.advanced.model);
  const effectiveAddress = dirty ? baseUrl : cfg.advanced.baseUrl;

  async function choosePreset(id: string) {
    setError('');
    setSvcMsg('');
    if (id === 'custom') {
      setManualOpen(true);
      return;
    }
    const preset = SERVICE_PRESETS.find((p) => p.id === id);
    if (!preset || svcBusy || busy) return;
    setSvcBusy(true);
    try {
      if (cfg.advanced.baseUrl !== preset.baseUrl || cfg.advanced.model !== preset.model) {
        await invokeCmd('cfg_patch', { patch: serviceChanges(cfg.advanced, preset.baseUrl, preset.model).patch });
      }
      setAddress(preset.baseUrl);
      setName(preset.model);
      onDirty(false);
      await onChanged();
      setSvcMsg(`已填好${preset.shortName}的接口地址和模型名。`);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setSvcBusy(false);
    }
  }

  async function saveService() {
    if (!validServiceAddress(baseUrl)) {
      setError('请填写完整的服务地址（以 https:// 开头，到 /v1 这一层即可，不要填 /chat/completions 或账号密码）。');
      return;
    }
    if (!modelName.trim()) return setError('请填写模型名称，例如 deepseek-chat 或 qwen-plus。');
    setSvcBusy(true);
    setError('');
    try {
      await invokeCmd('cfg_patch', { patch });
      await onChanged();
      onDirty(false);
      setSvcMsg('接口配置已保存');
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setSvcBusy(false);
    }
  }

  return (
    <div className="wp-card wp-service-card">
      <div className="wp-card-title">1. 选择 AI 服务商</div>
      <p className="wp-card-note">
        连接方式是 <strong>OpenAI 兼容接口（Chat Completions）</strong>，密钥在服务商后台领取后粘贴到下面即可。
      </p>

      <div className="wp-preset-grid" role="group" aria-label="选择 AI 服务商">
        {SERVICE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="wp-preset-chip"
            aria-pressed={activePreset?.id === preset.id}
            disabled={svcBusy || busy}
            onClick={() => void choosePreset(preset.id)}
          >
            {preset.shortName}
          </button>
        ))}
        <button
          type="button"
          className="wp-preset-chip"
          aria-pressed={!activePreset || manualOpen}
          disabled={svcBusy || busy}
          onClick={() => void choosePreset('custom')}
        >
          自定义
        </button>
      </div>

      <div className="wp-service-protocol" aria-label="接口协议与请求地址">
        <div className="wp-protocol-row">
          <span className="wp-protocol-label">接口协议</span>
          <span>OpenAI Chat Completions（HTTPS POST · Bearer 密钥鉴权）</span>
        </div>
        <div className="wp-protocol-row">
          <span className="wp-protocol-label">请求地址</span>
          <code className="wp-protocol-url">{chatCompletionsUrl(effectiveAddress) || 'https://你的接口地址/v1/chat/completions'}</code>
        </div>
        <div className="wp-protocol-row">
          <span className="wp-protocol-label">当前模型</span>
          <span className="wp-protocol-model">{dirty ? modelName : cfg.advanced.model || '未填写'}</span>
        </div>
      </div>

      {activePreset ? (
        <div className="wp-key-source-guide">
          <p className="wp-card-note">{activePreset.consoleTip}</p>
          {activePreset.consoleUrl && (
            <a
              className="wp-btn wp-btn--ghost wp-btn--tiny wp-link-btn-native"
              href={activePreset.consoleUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink aria-hidden="true" size={13} />
              {activePreset.id === 'team' ? '打开团队服务后台' : `去 ${activePreset.shortName} 领密钥`}
            </a>
          )}
        </div>
      ) : null}

      {error && <p role="alert" className="wp-error">{error}</p>}
      <div className="wp-card-actions wp-service-msg-row">
        {svcMsg ? <span className="wp-card-note" role="status">{svcMsg}</span> : null}
      </div>

      <details
        className="wp-service-advanced"
        open={manualOpen}
        onToggle={(e) => setManualOpen(e.currentTarget.open)}
      >
        <summary>手动修改接口地址与模型名（一般不用改）</summary>
        <p className="wp-card-note">
          填到 <code>/v1</code>（或平台指定的 Base URL）即可，程序会自动请求 <code>/chat/completions</code>，不要重复带上。更换服务商地址后需重新确认「AI 自动整理」开关。
        </p>
        <label className="wp-field">
          <span className="wp-field-label">接口地址（Base URL）</span>
          <input
            className="wp-input"
            value={baseUrl}
            disabled={svcBusy || busy}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.deepseek.com/v1"
            onChange={(e) => {
              setSvcMsg('');
              setError('');
              setAddress(e.target.value);
              onDirty(serviceChanges(cfg.advanced, e.target.value, modelName).dirty);
            }}
          />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">模型名称（Model）</span>
          <input
            className="wp-input"
            value={modelName}
            disabled={svcBusy || busy}
            spellCheck={false}
            placeholder="deepseek-chat"
            onChange={(e) => {
              setSvcMsg('');
              setError('');
              setName(e.target.value);
              onDirty(serviceChanges(cfg.advanced, baseUrl, e.target.value).dirty);
            }}
          />
        </label>
        <div className="wp-card-actions">
          <button
            type="button"
            className="wp-btn wp-btn--primary"
            disabled={svcBusy || busy || !dirty}
            onClick={() => void saveService()}
          >
            {svcBusy ? '正在保存…' : '保存接口配置'}
          </button>
        </div>
      </details>
    </div>
  );
}
