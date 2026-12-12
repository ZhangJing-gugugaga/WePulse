/**
 * 设置 · 高级设置（折叠，供管理员）：更换识别服务设置、导入标准 JSON 夹具。
 *
 * 成员界面默认收起，避免误触。
 */

import React, { useState } from 'react';
import type { ConfigView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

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

  const save = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await invokeCmd('cfg_patch', { patch: { advanced: { model: model.trim(), baseUrl: baseUrl.trim() } } });
      setTip('已保存');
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
          <input className="wp-input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">默认用的那一项</span>
          <input className="wp-input" value={model} onChange={(e) => setModel(e.target.value)} />
        </label>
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
            placeholder="例如 D:\\data\\sample.json"
            onChange={(e) => setFixturePath(e.target.value)}
          />
        </label>
        <div className="wp-card-actions">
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
