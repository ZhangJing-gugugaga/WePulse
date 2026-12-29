import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { ConfigView, ModelProtocol } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { serviceChanges, validServiceAddress } from './serviceSettings';
import { SERVICE_PRESETS, PROTOCOLS, requestUrl, matchPreset } from './servicePresets';

interface Props {
  cfg: ConfigView;
  busy: boolean;
  onChanged: () => Promise<void>;
  onDirty: (dirty: boolean) => void;
}

export function ServiceConfigCard({ cfg, busy, onChanged, onDirty }: Props) {
  const [baseUrl, setAddress] = useState(cfg.advanced.baseUrl);
  const [modelName, setName] = useState(cfg.advanced.model);
  const [protocol, setProtocol] = useState<ModelProtocol>(cfg.advanced.protocol ?? 'chat');
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const [error, setError] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const { dirty, patch } = serviceChanges(cfg.advanced, baseUrl, modelName, protocol);
  const activePreset = matchPreset(baseUrl, modelName, protocol);
  const valid = validServiceAddress(baseUrl);
  const validModel = !!modelName.trim() && (protocol !== 'gemini' || /^(models\/)?[a-z0-9._-]+$/i.test(modelName.trim()));

  function edit(address: string, name: string, next: ModelProtocol = 'chat') {
    setAddress(address);
    setName(name);
    setProtocol(next);
    onDirty(serviceChanges(cfg.advanced, address, name, next).dirty);
    setError('');
    setSvcMsg('');
  }

  function choosePreset(id: string) {
    if (id === 'custom') {
      setManualOpen(true);
      return;
    }
    const preset = SERVICE_PRESETS.find((p) => p.id === id);
    if (!preset || svcBusy || busy) return;
    edit(preset.baseUrl, preset.model, preset.protocol);
    setManualOpen(false);
  }

  async function saveService() {
    if (!valid) {
      setError('请填 HTTPS 根地址，去掉具体请求路径、账号和查询参数。本机回环地址可用 HTTP。');
      return;
    }
    if (!validModel) return setError('请核对模型名称。Gemini 模型名仅支持字母、数字、点、横线和下划线。');
    setSvcBusy(true);
    setError('');
    try {
      await invokeCmd('cfg_patch', { patch });
      await onChanged();
      onDirty(false);
      setSvcMsg(patch.privacy ? '已切换服务，请重新填写密钥并测试。' : '接口配置已保存');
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
        选择预设或自定义接口。待办识别、文章摘要和聊天助手共用这项设置。
      </p>

      <div className="wp-preset-grid" role="group" aria-label="选择 AI 服务商">
        {SERVICE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="wp-preset-chip"
            aria-pressed={!manualOpen && activePreset?.id === preset.id}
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
          <span>{PROTOCOLS[protocol].label} · {PROTOCOLS[protocol].auth}</span>
        </div>
        <div className="wp-protocol-row">
          <span className="wp-protocol-label">请求地址</span>
          <code className="wp-protocol-url">{valid && validModel ? requestUrl(patch.advanced) : '请核对接口地址和模型名称'}</code>
        </div>
        <div className="wp-protocol-row">
          <span className="wp-protocol-label">{dirty ? '待保存模型' : '当前模型'}</span>
          <span className="wp-protocol-model">{modelName || '未填写'}</span>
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

      <details
        className="wp-service-advanced"
        open={manualOpen}
        onToggle={(e) => setManualOpen(e.currentTarget.open)}
      >
        <summary>自定义协议、接口地址和模型</summary>
        <p className="wp-card-note">
          填写服务商提供的根地址，保留版本号。上方会自动补全请求路径。本机服务可用 http://127.0.0.1 加端口。
        </p>
        <label className="wp-field">
          <span className="wp-field-label">请求协议</span>
          <select className="wp-input" value={protocol} disabled={svcBusy || busy}
            onChange={(e) => edit(baseUrl, modelName, e.target.value as ModelProtocol)}>
            {Object.entries(PROTOCOLS).map(([value, info]) => <option value={value} key={value}>{info.label}</option>)}
          </select>
        </label>
        <label className="wp-field">
          <span className="wp-field-label">接口地址（Base URL）</span>
          <input
            className="wp-input"
            value={baseUrl}
            disabled={svcBusy || busy}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.deepseek.com/v1"
            onChange={(e) => edit(e.target.value, modelName, protocol)}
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
            onChange={(e) => edit(baseUrl, e.target.value, protocol)}
          />
        </label>
      </details>
      {error && <p role="alert" className="wp-error">{error}</p>}
      {svcMsg && <p className="wp-card-note" role="status">{svcMsg}</p>}
      {dirty && <>
        {patch.privacy && <p className="wp-card-note" role="status">保存后将停用旧密钥，需重新测试并确认 AI 自动整理。已有待办不受影响。</p>}
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--ghost" disabled={svcBusy || busy}
            onClick={() => edit(cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol)}>取消更改</button>
          <button
            type="button"
            className="wp-btn wp-btn--primary"
            disabled={svcBusy || busy || !dirty}
            onClick={() => void saveService()}
          >
            {svcBusy ? '正在保存…' : '保存接口配置'}
          </button>
        </div>
      </>}
    </div>
  );
}
