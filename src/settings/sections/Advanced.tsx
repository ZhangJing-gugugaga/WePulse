/**
 * 设置 · 高级设置：版本与在线更新、更新源配置、隔离校验标准 JSON。
 */

import React, { useEffect, useState } from 'react';
import { ArrowDownCircle, RefreshCw } from 'lucide-react';
import type { ConfigView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { formatUpdateProgress, updateProgressRatio, useUpdater } from '../../lib/useUpdater';

export interface AdvancedProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function Advanced({ cfg, onChanged }: AdvancedProps): React.ReactElement {
  const [fixturePath, setFixturePath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  const [appVersion, setAppVersion] = useState('');
  const [updateUrlInput, setUpdateUrlInput] = useState(cfg.advanced.updateUrl ?? '');
  const [savingUrl, setSavingUrl] = useState(false);
  const [urlMsg, setUrlMsg] = useState('');
  const [urlErr, setUrlErr] = useState('');
  const updater = useUpdater();

  useEffect(() => {
    setUpdateUrlInput(cfg.advanced.updateUrl ?? cfg.advanced.defaultUpdateUrl ?? '');
  }, [cfg.advanced.updateUrl, cfg.advanced.defaultUpdateUrl]);

  useEffect(() => {
    void invokeCmd('app_info', {}).then((info) => setAppVersion(info.version)).catch(() => {});
  }, []);

  const defaultUpdateUrl = cfg.advanced.defaultUpdateUrl ?? 'https://moonzj.com/wepulse/latest.json';
  const progressRatio = updateProgressRatio(updater.progress);

  const saveUpdateUrl = async (nextUrl: string) => {
    setSavingUrl(true);
    setUrlMsg('');
    setUrlErr('');
    try {
      await invokeCmd('cfg_patch', { patch: { advanced: { updateUrl: nextUrl } } });
      await onChanged();
      setUrlMsg(nextUrl.trim() ? '更新地址已保存。' : '已恢复默认更新地址。');
    } catch (e) {
      setUrlErr(toAppError(e).userMessage);
    } finally {
      setSavingUrl(false);
    }
  };

  const clearIgnoredVersion = async () => {
    try {
      await invokeCmd('cfg_patch', { patch: { advanced: { updateIgnoredVersion: '' } } });
      await onChanged();
    } catch {
      /* 忽略清理失败不影响手动检查 */
    }
  };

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
      <p className="wp-card-note">在这里检查软件更新，或进行进阶配置与本机数据校验。</p>
      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-update-head">
          <div>
            <div className="wp-card-title">版本与在线更新</div>
            <p className="wp-card-note">
              当前版本：<strong>v{updater.info?.currentVersion || appVersion || '0.2.1'}</strong>
              {' · '}有新版时可自行决定是否升级，更新过程保留全部待办与设置。
            </p>
          </div>
          <button
            type="button"
            className="wp-btn"
            disabled={updater.phase === 'checking' || updater.phase === 'downloading' || updater.phase === 'installing'}
            onClick={() => void updater.check(true)}
          >
            <RefreshCw aria-hidden="true" size={14} className={updater.phase === 'checking' ? 'wp-spin' : undefined} />
            {updater.phase === 'checking' ? '正在检查…' : '检查更新'}
          </button>
        </div>

        {updater.phase === 'up-to-date' && (
          <div className="wp-banner wp-banner--neutral wp-update-status">
            当前已是最新版本（v{updater.info?.currentVersion || appVersion || '0.2.1'}）。
          </div>
        )}

        {updater.phase === 'error' && updater.error && (
          <div className="wp-error wp-update-status" role="alert">{updater.error}</div>
        )}

        {updater.phase === 'available' && updater.info?.version && (
          <div className="wp-update-found">
            <div className="wp-update-found-title">
              <ArrowDownCircle aria-hidden="true" size={16} />
              <span>发现新版本 v{updater.info.version}</span>
            </div>
            {updater.info.body ? <pre className="wp-update-notes">{updater.info.body}</pre> : null}
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--primary" onClick={() => void updater.install()}>
                立即下载并更新
              </button>
              <button
                type="button"
                className="wp-btn wp-btn--ghost"
                onClick={async () => {
                  await updater.ignoreVersion();
                  await onChanged();
                }}
              >
                忽略此版本
              </button>
            </div>
          </div>
        )}

        {(updater.phase === 'downloading' || updater.phase === 'installing') && (
          <div className="wp-update-progress" role="status">
            <div className="wp-update-progress-text">{formatUpdateProgress(updater.progress)}</div>
            <div className="wp-update-bar-track" aria-hidden="true">
              <div
                className={`wp-update-bar-fill ${progressRatio == null ? 'wp-update-bar-fill--indeterminate' : ''}`}
                style={progressRatio != null ? { transform: `scaleX(${progressRatio})` } : undefined}
              />
            </div>
          </div>
        )}

        {cfg.advanced.updateIgnoredVersion && updater.phase !== 'available' && (
          <p className="wp-card-note wp-update-ignored-note">
            已忽略 v{cfg.advanced.updateIgnoredVersion} 的启动提醒。
            <button type="button" className="wp-link-btn" onClick={() => void clearIgnoredVersion()}>取消忽略</button>
          </p>
        )}

        <details className="wp-update-source">
          <summary>自定义更新地址（可选）</summary>
          <p className="wp-card-note">
            默认地址：<code>{defaultUpdateUrl}</code>。支持用逗号或换行填多个备用地址；留空即恢复默认。
          </p>
          {urlErr ? <div className="wp-error">{urlErr}</div> : null}
          {urlMsg ? <div className="wp-banner wp-banner--neutral">{urlMsg}</div> : null}
          <label className="wp-field">
            <span className="wp-field-label">更新清单地址（latest.json）</span>
            <input
              className="wp-input"
              value={updateUrlInput}
              placeholder={defaultUpdateUrl}
              onChange={(e) => { setUrlErr(''); setUrlMsg(''); setUpdateUrlInput(e.target.value); }}
            />
          </label>
          <div className="wp-card-actions">
            <button
              type="button"
              className="wp-btn"
              disabled={savingUrl}
              onClick={() => void saveUpdateUrl(updateUrlInput)}
            >
              保存更新地址
            </button>
            <button
              type="button"
              className="wp-btn wp-btn--ghost"
              disabled={savingUrl || updateUrlInput.trim() === defaultUpdateUrl}
              onClick={() => {
                setUpdateUrlInput(defaultUpdateUrl);
                void saveUpdateUrl('');
              }}
            >
              恢复默认
            </button>
          </div>
        </details>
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
