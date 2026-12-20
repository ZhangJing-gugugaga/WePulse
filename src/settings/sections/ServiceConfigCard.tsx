import { useState } from 'react';
import type { ConfigView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { serviceChanges, validServiceAddress } from './serviceSettings';

interface Props {
  cfg: ConfigView;
  busy: boolean;
  onChanged: () => Promise<void>;
  onDirty: (dirty: boolean) => void;
}

export function ServiceConfigCard({ cfg, busy, onChanged, onDirty }: Props) {
  const [baseUrl, setAddress] = useState(cfg.advanced.baseUrl);
  const [modelName, setName] = useState(cfg.advanced.model);
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const [error, setError] = useState('');
  const { dirty, patch } = serviceChanges(cfg.advanced, baseUrl, modelName);
  function setBaseUrl(value: string) {
    setAddress(value);
    onDirty(serviceChanges(cfg.advanced, value, modelName).dirty);
  }
  function setModelName(value: string) {
    setName(value);
    onDirty(serviceChanges(cfg.advanced, baseUrl, value).dirty);
  }
  async function saveService() {
    if (!validServiceAddress(baseUrl)) return setError('请填写完整的服务地址，不要附加账号或密钥。');
    if (!modelName.trim()) return setError('请填写识别服务名称。');
    setSvcBusy(true);
    try {
      await invokeCmd('cfg_patch', { patch });
      await onChanged();
      setSvcMsg('已保存');
    } catch (e) { setError(toAppError(e).userMessage); }
    finally { setSvcBusy(false); }
  }
  return (
      <div className="wp-card">
        <div className="wp-card-title">识别服务</div>
        <p className="wp-card-note">按服务商提供的信息填写。更换地址后需重新同意发送消息。</p>
        <label className="wp-field">
          <span className="wp-field-label">服务地址</span>
          <input className="wp-input" value={baseUrl} disabled={svcBusy || busy} autoComplete="off" spellCheck={false}
            onChange={(e) => { setSvcMsg(''); setError(''); setBaseUrl(e.target.value); }} />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">识别服务名称</span>
          <input className="wp-input" value={modelName} disabled={svcBusy || busy} spellCheck={false}
            onChange={(e) => { setSvcMsg(''); setError(''); setModelName(e.target.value); }} />
        </label>
        {error && <p role="alert" className="wp-error">{error}</p>}
        <div className="wp-card-actions">
          <button type="button" className="wp-btn" disabled={svcBusy || busy || !dirty} onClick={() => void saveService()}>
            {svcBusy ? '正在保存…' : '保存服务配置'}
          </button>
          {svcMsg ? <span className="wp-card-note">{svcMsg}</span> : null}
        </div>
      </div>

  );
}
