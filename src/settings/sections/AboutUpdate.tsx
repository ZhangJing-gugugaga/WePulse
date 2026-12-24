/**
 * 设置 · 关于与更新：只保留普通用户需要的版本查看与一键更新。
 * 自定义更新地址、聊天记录文件校验等开发/测试入口不再暴露给日常用户。
 */

import React, { useEffect, useState } from 'react';
import { ArrowDownCircle, RefreshCw } from 'lucide-react';
import { invokeCmd } from '../../ipc/client';
import type { ConfigView } from '../../ipc/contract';
import { formatUpdateProgress, updateProgressRatio, useUpdater } from '../../lib/useUpdater';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

export interface AboutUpdateProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

export function AboutUpdate({ cfg, onChanged }: AboutUpdateProps): React.ReactElement {
  const [appVersion, setAppVersion] = useState('');
  const updater = useUpdater();

  useEffect(() => {
    void invokeCmd('app_info', {}).then((info) => setAppVersion(info.version)).catch(() => {});
  }, []);

  const currentVersion = updater.info?.currentVersion || appVersion || '0.2.1';
  const progressRatio = updateProgressRatio(updater.progress);
  const busy = updater.phase === 'checking' || updater.phase === 'downloading' || updater.phase === 'installing';

  const clearIgnoredVersion = async () => {
    try {
      await invokeCmd('cfg_patch', { patch: { advanced: { updateIgnoredVersion: '' } } });
      await onChanged();
    } catch {
      /* 忽略清理失败不影响手动检查 */
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">关于与更新</h2>
      <p className="wp-section-sub">软件会在有新版本时提醒你，是否升级由你决定；更新不会丢待办和设置。</p>

      <div className="wp-card">
        <div className="wp-update-head">
          <div>
            <div className="wp-card-title">WePulse 版本 {currentVersion ? `v${currentVersion}` : ''}</div>
            <p className="wp-card-note">点下面按钮可手动检查一次新版本。</p>
          </div>
          <button
            type="button"
            className="wp-btn wp-btn--primary"
            disabled={busy}
            onClick={() => void updater.check(true)}
          >
            <RefreshCw aria-hidden="true" size={14} className={updater.phase === 'checking' ? 'wp-spin' : undefined} />
            {updater.phase === 'checking' ? '正在检查…' : '检查更新'}
          </button>
        </div>

        {updater.phase === 'up-to-date' && (
          <div className="wp-test-result wp-test-result--ok" role="status">
            当前已是最新版本（v{currentVersion}）。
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
                不再提醒这个版本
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
            <button type="button" className="wp-link-btn" onClick={() => void clearIgnoredVersion()}>恢复提醒</button>
          </p>
        )}
      </div>

      <div className="wp-card wp-card--quiet">
        <div className="wp-card-title">遇到问题需要帮助？</div>
        <p className="wp-card-note">复制一份本机运行状态说明（不含聊天内容和密钥）发给帮你安装的人。</p>
        <div className="wp-card-actions"><DiagnosticCopy /></div>
      </div>
    </section>
  );
}
