/**
 * 设置 · 隐私与备份：微信只读说明、AI 自动整理开关、备份恢复与移除群清理。
 *
 * 文案原则：先把「产品如何保护你」讲清楚，不拿「违反协议 / 存在账号风险」当标题吓唬用户；
 * 归属与规则边界用安静的小字如实交代。
 */

import React, { useState } from 'react';
import type { ConfigView, GroupView, PurgeMode, PurgePreview } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';
import { hostOf } from './servicePresets';
import { groupLabels } from '../onboarding/groupRules';

export interface PrivacyBackupProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

const PURGE_LABEL: Record<PurgeMode, string> = {
  none: '以后不再读取这个群，已有的待办和原话先留着',
  derived: '清除这个群的原话和自动生成的待办，保留我手动记的待办',
  all: '清除这个群的所有相关记录和待办（包括手动记的）',
};

export function PrivacyBackup({ cfg, onChanged }: PrivacyBackupProps): React.ReactElement {
  const [target, setTarget] = useState<GroupView | null>(null);
  const [preview, setPreview] = useState<PurgePreview | null>(null);
  const [purge, setPurge] = useState<PurgeMode>('none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');
  const names = groupLabels(cfg.groups);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const updatePermission = async (permission: keyof ConfigView['privacy'], enabled: boolean) => {
    setError('');
    setTip('');
    setPrivacyBusy(true);
    try {
      const revoke = permission === 'wxRiskAccepted' && !enabled;
      await invokeCmd('cfg_patch', { patch: revoke
        ? { privacy: { wxRiskAccepted: false, modelNoticeAccepted: false }, read: { mode: 'manual' } }
        : { privacy: { [permission]: enabled } } });
      await onChanged();
      setTip(revoke
        ? '已关闭微信读取与 AI 自动整理，已有待办会保留。'
        : enabled
          ? '已开启。可以到「微信与群聊」查看勾选和连接状态。'
          : '已关闭 AI 自动整理，后续新消息不再发给 AI；你仍可手动记待办。');
    } catch (e) { setError(toAppError(e).userMessage); }
    finally { setPrivacyBusy(false); }
  };

  const [transferTip, setTransferTip] = useState('');
  const transfer = async (restoreFile: boolean) => {
    setBusy(true);
    setTransferTip('');
    try {
      const count = await invokeCmd('backup_transfer', {restoreFile});
      if (count == null) return;
      if (restoreFile) await onChanged();
      setTransferTip((restoreFile ? '恢复完成，共 ' : '备份已保存，共 ') + count + ' 条待办。' +
        (restoreFile ? '换电脑后请重新连接微信并选择要整理的群。' : ''));
    } catch (e) {
      setTransferTip(toAppError(e).userMessage);
    } finally { setBusy(false); }
  };

  const openPreview = async (g: GroupView): Promise<void> => {
    setBusy(true);
    setError('');
    setTip('');
    setTarget(null);
    setPreview(null);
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
      await invokeCmd('groups_remove', { groupId: target.id, purge });
      setTip(`已移除「${names.get(target.id)}」，以后不再读取它。`);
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
      <p className="wp-section-sub">你的聊天和待办默认留在这台电脑上，发不发、留多久都由你说了算。</p>
      {error ? <div className="wp-error" role="alert">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral" role="status">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">本机微信读取</div>
        <p className="wp-card-note">
          WePulse 只在<strong>你自己的电脑</strong>上读取你勾选的会话，只看不改——不会修改、删除微信里的消息，也不会替你在群里发言。
        </p>
        <label className="wp-switch">
          <input type="checkbox" checked={cfg.privacy.wxRiskAccepted} disabled={privacyBusy || busy}
            onChange={e => void updatePermission('wxRiskAccepted', e.target.checked)}/>
          <span>允许读取我在电脑上已登录的微信里勾选的会话</span>
        </label>
        <p className="wp-fine-print">本工具是个人效率辅助软件，与腾讯微信无官方关联。请在自己有权使用的电脑和会话上开启，并遵守微信的使用规则。</p>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">AI 自动整理</div>
        <p className="wp-card-note">
          开启后，会把<strong>你勾选会话</strong>里的文字片段、发言人、时间和你的群昵称，发给你选择的 AI 服务（<bdi>{hostOf(cfg.advanced.baseUrl)}</bdi>）来帮你找出要做的事。
          未勾选的群聊和私聊、图片及文件不会发送。关掉后仍可手动记待办。
        </p>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={cfg.privacy.modelNoticeAccepted}
            disabled={privacyBusy || busy || (!cfg.privacy.wxRiskAccepted && !cfg.privacy.modelNoticeAccepted)}
            onChange={(e) => void updatePermission('modelNoticeAccepted', e.target.checked)}
          />
          <span>允许把勾选会话的文字发给上面的 AI 服务整理待办</span>
        </label>
        <p className="wp-fine-print">自动整理不上传语音。使用「中转转写」时，每次另行确认要发送的语音和服务地址。</p>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">备份与恢复</div>
        <p className="wp-card-note">备份文件未加密，含待办标题、手记、会话名称、纠偏规则和部分设置，请妥善保存。仅可在空库恢复，之后需重新连接微信并勾选会话。</p>
        <p className="wp-card-note">不含聊天原文、密钥、回复候选的忽略记录，以及本机的转派备注、阻塞原因和催办记录。</p>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn" disabled={busy} onClick={() => void transfer(false)}>
            导出备份文件
          </button>
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy} onClick={() => void transfer(true)}>
            从备份文件恢复
          </button>
        </div>
        {transferTip && <p role="status" className="wp-card-note">{transferTip}</p>}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">不再看的群</div>
        <p className="wp-card-note">点「移除」可以停止看某个群，并顺便清理它在本机留下的记录。想临时停一下，去「微信与群聊」把读取方式改成「暂停整理」即可。</p>
        {!cfg.groups.length && <div className="wp-muted">当前没有已添加的群。</div>}
        <ul className="wp-group-list">
          {cfg.groups.map((g) => (
            <li key={g.id} className="wp-group-item wp-remove-row">
              <span className="wp-group-name">{names.get(g.id)}</span>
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
            <div className="wp-card-title">移除「{names.get(target.id)}」</div>
            <p className="wp-card-note">这个群目前在本机关联了 {preview.todos} 条待办、{preview.messages} 条原话。清除后无法撤销，请选择怎么处理：</p>
            <div className="wp-remove-options">
              {(Object.keys(PURGE_LABEL) as PurgeMode[]).map((mode) => (
                <label className="wp-radio" key={mode}>
                  <input
                    type="radio"
                    name="wp-purge-mode"
                    checked={purge === mode}
                    disabled={busy}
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
    </section>
  );
}
