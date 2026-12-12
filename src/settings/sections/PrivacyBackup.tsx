/**
 * 设置 · 隐私与备份：外发告知、移除群与清理范围确认。
 *
 * S16：先显示影响范围（待办 / 原文 / 衍生数据 / 排队外发）→ 用户确认后才执行。
 * 备份走 Windows 文件对话框，恢复仅允许写入空库。
 */

import React, { useState } from 'react';
import type { ConfigView, GroupView, PurgeMode, PurgePreview } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';

export interface PrivacyBackupProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

const PURGE_LABEL: Record<PurgeMode, string> = {
  none: '只停止后续读取，保留已有待办和原文',
  derived: '清除原文与衍生数据，保留手工待办',
  all: '连同这个群的待办一起清除',
};

export function PrivacyBackup({ cfg, onChanged }: PrivacyBackupProps): React.ReactElement {
  const [target, setTarget] = useState<GroupView | null>(null);
  const [preview, setPreview] = useState<PurgePreview | null>(null);
  const [purge, setPurge] = useState<PurgeMode>('none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  const [transferTip, setTransferTip] = useState('');
  const transfer = async (restoreFile: boolean) => {
    setBusy(true);
    setTransferTip('');
    try {
      const count = await invokeCmd('backup_transfer', {restoreFile});
      if (count == null) return;
      if (restoreFile) await onChanged();
      setTransferTip((restoreFile ? '恢复完成，共 ' : '备份已保存，共 ') + count + ' 条待办。' +
        (restoreFile ? '请重新连接微信、确认选群并开启所需提醒。' : ''));
    } catch (e) {
      setTransferTip(toAppError(e).userMessage);
    } finally { setBusy(false); }
  };

  const openPreview = async (g: GroupView): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('groups_purge_preview', { groupId: g.id });
      setTarget(g);
      setPreview(res);
      setPurge('none');
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async (): Promise<void> => {
    if (!target) return;
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('groups_remove', { groupId: target.id, purge });
      setTip(
        `已移除「${target.name}」。清除了 ${res.purged.todos} 条待办、${res.purged.messages} 条原文；` +
          '这个群的新消息不再读取，其余群照常。',
      );
      setTarget(null);
      setPreview(null);
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">隐私与备份</h2>
      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">内容外发</div>
        <p className="wp-card-note">
          选中群的消息会发给团队的识别服务，用来判断哪些是你的待办。群里其他成员的发言同样会被处理，
          请先确认群内消息适合外发。当前服务地址为 {cfg.advanced.baseUrl}。
        </p>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={cfg.privacy.modelNoticeAccepted}
            onChange={(e) =>
              void invokeCmd('cfg_patch', {
                patch: { privacy: { modelNoticeAccepted: e.target.checked } },
              }).then(() => onChanged()).catch(e => setError(toAppError(e).userMessage))
            }
          />
          <span>允许向这个服务发送所选群的识别内容</span>
        </label>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">停止看某个群</div>
        <p className="wp-card-note">
          可在「微信与读取」暂停指定群。移除前可核对影响范围，已导出的备份不受影响。
        </p>
        {!cfg.groups.length && <div className="wp-muted">当前没有可移除的群。</div>}
        <ul className="wp-group-list">
          {cfg.groups.map((g) => (
            <li key={g.id} className="wp-group-item">
              <span className="wp-group-name">{g.name}</span>
              {g.paused ? <span className="wp-tag wp-tag--muted">已暂停</span> : null}
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => void openPreview(g)}
                disabled={busy}
              >
                移除…
              </button>
            </li>
          ))}
        </ul>

        {target && preview ? (
          <div className="wp-remove-confirm">
            <div className="wp-card-title">移除「{target.name}」会影响这些内容</div>
            <ul className="wp-impact-list">
              <li>已有待办：{preview.todos} 条</li>
              <li>已保存的原话：{preview.messages} 条</li>
              <li>覆盖缺口记录：{preview.gaps} 段</li>
              <li>读取记录：{preview.runs} 次</li>
              <li>排队等待外发的内容：会一并停掉</li>
            </ul>
            <div className="wp-remove-options">
              {(Object.keys(PURGE_LABEL) as PurgeMode[]).map((mode) => (
                <label className="wp-radio" key={mode}>
                  <input
                    type="radio"
                    name="wp-purge-mode"
                    checked={purge === mode}
                    onChange={() => setPurge(mode)}
                  />
                  <span>{PURGE_LABEL[mode]}</span>
                </label>
              ))}
            </div>
            <div className="wp-card-actions">
              <button
                type="button"
                className="wp-btn wp-btn--ghost"
                onClick={() => {
                  setTarget(null);
                  setPreview(null);
                }}
                disabled={busy}
              >
                取消
              </button>
              <button type="button" className="wp-btn wp-btn--danger" onClick={() => void confirmRemove()} disabled={busy}>
                确认移除
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">备份与恢复</div>
        <p className="wp-card-note">备份未加密，可能包含任务标题、手记、群名、昵称和纠偏规则。旧版备份还可能包含群消息原文。请将新旧文件都作为敏感资料妥善保管。</p>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy} onClick={() => void transfer(false)}>
            导出备份
          </button>
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy} onClick={() => void transfer(true)}>
            导入备份
          </button>
        </div>
        <p className="wp-card-note">只能恢复到空清单的新设备。导入后需重连微信、填写密钥、重新选群并开启提醒。</p>
        {transferTip && <p role="status" className="wp-card-note">{transferTip}</p>}
      </div>
    </section>
  );
}
