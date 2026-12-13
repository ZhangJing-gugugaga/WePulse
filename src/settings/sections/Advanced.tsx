/**
 * 设置 · 高级设置（供管理员使用）：更换识别服务、隔离校验标准 JSON。
 *
 * 更改地址后需在隐私与备份重新确认外发。
 */

import React, { useState } from 'react';
import type { ConfigView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { validServiceAddress } from './serviceSettings';

export interface AdvancedProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function Advanced({ cfg, onChanged }: AdvancedProps): React.ReactElement {
  const [model, setModel] = useState(cfg.advanced.model);
  const [baseUrl, setBaseUrl] = useState(cfg.advanced.baseUrl);
  const [fixturePath, setFixturePath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  const changedAddress = baseUrl.trim().replace(/\/+$/, '') !== cfg.advanced.baseUrl.replace(/\/+$/, '');
  const pickFixture = async () => {
    setTip('');
    setError('');
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ multiple: false, filters: [{name: 'JSON', extensions: ['json']}] });
      if (typeof picked === 'string') setFixturePath(picked);
    } catch {
      setError('文件选择器暂时不可用，请直接粘贴完整文件路径。');
    }
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError('');
    setTip('');
    try {
      if (!validServiceAddress(baseUrl)) {
        setError('请填写完整的服务地址，不要在地址中附加账号、密钥或其他参数。');
        return;
      }
      if (!model.trim()) {
        setError('请填写团队提供的识别服务名称。');
        return;
      }
      await invokeCmd('cfg_patch', { patch: { advanced: { model: model.trim(), baseUrl: baseUrl.trim() } } });
      setTip(changedAddress ? '地址已保存。请到「隐私与备份」确认新的外发范围。' : '已保存');
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const importFixture = async (): Promise<void> => {
    setBusy(true);
    setError('');
    setTip('');
    try {
      const res = await invokeCmd('import_fixture', { path: fixturePath.trim() });
      setTip(`校验完成，去重后共 ${res.count} 条。未写入清单。`);
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">高级设置</h2>
      <p className="wp-card-note">这一部分由管理员使用，日常使用不需要改。</p>
      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">识别服务</div>
        <label className="wp-field">
          <span className="wp-field-label">服务地址</span>
          <input className="wp-input" value={baseUrl} disabled={busy} autoComplete="off" spellCheck={false}
            onChange={e => { setTip(''); setError(''); setBaseUrl(e.target.value); }} />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">识别服务名称</span>
          <input className="wp-input" value={model} disabled={busy} onChange={e => { setTip(''); setError(''); setModel(e.target.value); }} />
        </label>
        {changedAddress && <p className="wp-card-note">切换地址会暂停群内容外发。重新授权前，请核对新服务是否可以接收你的密钥和群消息。</p>}
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--primary" onClick={() => void save()} disabled={busy}>
            保存
          </button>
          <DiagnosticCopy />
        </div>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">本机校验聊天记录文件</div>
        <p className="wp-card-note">
          只在临时内存中校验格式和去重，不选群、不写入历史，也不发送给识别服务。
        </p>
        <label className="wp-field">
          <span className="wp-field-label">文件路径</span>
          <input
            className="wp-input"
            value={fixturePath}
            placeholder="例如 D:\data\sample.json"
            onChange={(e) => { setTip(''); setError(''); setFixturePath(e.target.value); }}
          />
        </label>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn" disabled={busy} onClick={() => void pickFixture()}>选择文件</button>
          <button
            type="button"
            className="wp-btn wp-btn--ghost"
            onClick={() => void importFixture()}
            disabled={busy || fixturePath.trim().length === 0}
          >
            校验文件
          </button>
        </div>
      </div>
    </section>
  );
}
