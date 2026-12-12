/**
 * 任务详情（留在面板内）：行动、时效、来源、判定依据、原话与变化、纠偏动作。
 *
 * 动作：完成 / 撤销 / 重新打开 / 直接关闭 / 一键推迟 / 非我任务 / 忽略此类 /
 *      复制群名 / 复制催办语 / 钉成便签 / 放回首屏。
 */

import React, { useState } from 'react';
import type { TodoDetail as TodoDetailDto } from '../ipc/contract';
import { ORIGIN_LABEL, STATUS_LABEL, UI } from '../lib/labels';
import { formatDateTime, formatDue, formatOverdue, toLocalInput, fromLocalInput } from '../lib/format';
import { writeClipboard } from '../lib/clipboard';
import { invokeCmd } from '../ipc/client';
import { PostponeMenu, type PostponePreset } from './PostponeMenu';

export interface TodoDetailProps {
  detail: TodoDetailDto;
  onBack: () => void;
  onComplete: (id: string) => void;
  onUndo: (id: string) => void;
  onReopen: (id: string) => void;
  onClose: (id: string) => void;
  onPostpone: (id: string, preset?: PostponePreset, until?: string) => void;
  onNotMine: (id: string) => void;
  onIgnoreKind: (id: string, scope: 'group' | 'account') => void;
  onPinNote: (id: string, pinned: boolean) => void;
  onUpdate: (
    id: string,
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; pinToTop?: boolean },
  ) => void;
}

const ROLE_LABEL: Record<string, string> = {
  primary: '最初原话',
  reschedule: '改期依据',
  completion: '完成依据',
  transfer: '转派依据',
  withdraw: '撤回提示',
  rebuilt: '补建来源',
};

const EVENT_LABEL: Record<string, string> = {
  created: '创建',
  reschedule: '改期',
  complete: '完成',
  undo: '撤销',
  reopen: '重新打开',
  close: '直接关闭',
  postpone: '推迟提醒',
  notMine: '标为非我任务',
  ignoreKind: '忽略此类',
  revokeRule: '撤销规则',
  suspectDone: '疑似完成',
  suspectTransferred: '疑似已转派',
  acceptTransfer: '确认移出',
  rejectTransfer: '否认转派',
  updated: '修改',
  done: '完成',
  closed: '关闭',
  update: '修改',
  pinNote: '钉成便签',
  unpinNote: '关闭便签',
  rebuiltMerge: '补建并入',
  archive: '归档',
};

export function TodoDetail({
  detail,
  onBack,
  onComplete,
  onUndo,
  onReopen,
  onClose,
  onPostpone,
  onNotMine,
  onIgnoreKind,
  onPinNote,
  onUpdate,
}: TodoDetailProps): React.ReactElement {
  const manual = detail.origin === "manual";
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyTip, setCopyTip] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(detail.title);
  const [dueDraft, setDueDraft] = useState(toLocalInput(detail.dueAtLocal));
  const [hasClockDraft, setHasClockDraft] = useState(detail.dueHasClock);
  const [ignoreOpen, setIgnoreOpen] = useState(false);

  const overdueText = formatOverdue(detail.overdueMinutes);
  const dueText = formatDue(detail.dueAtLocal, detail.dueHasClock);
  const isDone = detail.status === 'done' || detail.status === 'closed' || detail.status === 'archived';

  const copy = async (kind: 'group' | 'urge'): Promise<void> => {
    try {
      const res = await invokeCmd('todo_canned_text', { id: detail.id, kind });
      const ok = await writeClipboard(res.text);
      setCopyTip(ok ? UI.copied : UI.copyFailed);
    } catch {
      setCopyTip(UI.copyFailed);
    }
    setTimeout(() => setCopyTip(null), 1800);
  };

  const saveEdit = (): void => {
    const patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean } = {};
    if (titleDraft.trim() && titleDraft.trim() !== detail.title) {
      patch.title = titleDraft.trim();
    }
    const iso = fromLocalInput(dueDraft);
    if (dueDraft !== toLocalInput(detail.dueAtLocal) || hasClockDraft !== detail.dueHasClock) {
      patch.dueAtLocal = iso ?? '';
      patch.dueHasClock = hasClockDraft;
    }
    if (Object.keys(patch).length > 0) {
      onUpdate(detail.id, patch);
    }
    setEditing(false);
  };

  return (
    <div className="wp-detail">
      <div className="wp-detail-head">
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onBack}>
          ← {UI.backToList}
        </button>
        <div className="wp-detail-head-right">
          <button
            type="button"
            className="wp-btn wp-btn--ghost wp-btn--tiny"
            onClick={() => onPinNote(detail.id, !detail.pinnedNote)}
          >
            {detail.pinnedNote ? UI.unpinNote : UI.pinNote}
          </button>
        </div>
      </div>

      <div className="wp-detail-body">
        {editing ? (
          <div className="wp-detail-edit">
            <input autoFocus
              className="wp-input"
              value={titleDraft}
              maxLength={120}
              onChange={(e) => setTitleDraft(e.target.value)}
              aria-label="标题"
            />
            <div className="wp-detail-edit-row">
              <input
                type="datetime-local"
                className="wp-input"
                value={dueDraft}
                onChange={(e) => { setDueDraft(e.target.value); setHasClockDraft(!!e.target.value); }}
                aria-label="截止时间"
              />
              <label className="wp-check-inline">
                <input
                  type="checkbox"
                  checked={hasClockDraft}
                  onChange={(e) => setHasClockDraft(e.target.checked)}
                />
                <span>有明确钟点</span>
              </label>
            </div>
            <div className="wp-detail-edit-actions">
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setEditing(false)}>
                取消
              </button>
              <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={saveEdit}>
                保存
              </button>
            </div>
          </div>
        ) : (
          <h2 className="wp-detail-title" title={detail.title}>
            {detail.title}
          </h2>
        )}

        <div className="wp-detail-tags">
          {overdueText ? <span className="wp-tag wp-tag--danger">{overdueText}</span> : null}
          {dueText ? <span className="wp-tag wp-tag--time">{dueText}</span> : null}
          {!dueText && detail.dueRaw ? (
            <span className="wp-tag wp-tag--muted">原话：{detail.dueRaw}</span>
          ) : null}
          {!manual && <span className="wp-tag wp-tag--origin">{ORIGIN_LABEL[detail.origin]}</span>}
          {detail.postponeUntil && Date.parse(detail.postponeUntil) > Date.now() && !isDone && <span className="wp-tag wp-tag--origin">提醒 {formatDateTime(detail.postponeUntil)}</span>}
          {STATUS_LABEL[detail.status] ? (
            <span className="wp-tag wp-tag--status">{STATUS_LABEL[detail.status]}</span>
          ) : null}
          {!manual && detail.origin !== 'rebuilt' && !detail.modelConfirmed ? <span className="wp-tag wp-tag--muted">{UI.unconfirmed}</span> : null}
          {detail.groupName ? <span className="wp-tag wp-tag--muted">{detail.groupName}</span> : null}
          {detail.ownerName ? <span className="wp-tag wp-tag--muted">负责人：{detail.ownerName}</span> : null}
        </div>

        {/* 主操作区 */}
        <div className="wp-detail-actions">
          {!isDone ? (
            <button type="button" className="wp-btn wp-btn--primary" onClick={() => onComplete(detail.id)}>
              {UI.done}
            </button>
          ) : null}
          {detail.canUndo ? (
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => onUndo(detail.id)}>
              {UI.undo}
            </button>
          ) : null}
          {detail.canReopen && !detail.canUndo ? (
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => onReopen(detail.id)}>
              {UI.reopen}
            </button>
          ) : null}
          {!isDone ? (
            <>
              <div className="wp-popover-anchor">
                <button type="button" className="wp-btn wp-btn--ghost" onClick={() => setMenuOpen((v) => !v)}>
                  {UI.postpone}
                </button>
                {menuOpen ? (
                  <PostponeMenu
                    onPreset={(p) => {
                      setMenuOpen(false);
                      onPostpone(detail.id, p);
                    }}
                    onCustom={(until) => {
                      setMenuOpen(false);
                      onPostpone(detail.id, undefined, until);
                    }}
                    onClose={() => setMenuOpen(false)}
                  />
                ) : null}
              </div>
              <button type="button" className="wp-btn wp-btn--ghost" onClick={() => onClose(detail.id)}>
                {UI.closeDirect}
              </button>
            </>
          ) : null}
        </div>

        {/* 复制与纠偏 */}
        <div className="wp-detail-actions wp-detail-actions--second">
          {!manual && <><button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void copy('group')}>
            {UI.copyGroupName}
          </button>
          <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void copy('urge')}>
            {UI.copyUrge}
          </button></>}
          {!editing ? (
            <button
              type="button"
              className="wp-btn wp-btn--ghost wp-btn--tiny"
              onClick={() => {
                setTitleDraft(detail.title);
                setDueDraft(toLocalInput(detail.dueAtLocal));
                setHasClockDraft(detail.dueHasClock);
                setEditing(true);
              }}
            >
              修改
            </button>
          ) : null}
          {!isDone && (manual || detail.bucket === 'earlier') ? (
            <button
              type="button"
              className="wp-btn wp-btn--ghost wp-btn--tiny"
              onClick={() => onUpdate(detail.id, { pinToTop: true })}
            >
              {detail.bucket === 'earlier' ? '放回首屏' : '移到最前'}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => onNotMine(detail.id)}>
              {UI.notMine}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button
              type="button"
              className="wp-btn wp-btn--ghost wp-btn--tiny"
              onClick={() => setIgnoreOpen((v) => !v)}
            >
              {UI.ignoreKind}
            </button>
          ) : null}
          {copyTip ? <span className="wp-copy-tip">{copyTip}</span> : null}
        </div>

        {ignoreOpen ? (
          <div className="wp-ignore-confirm">
            <div className="wp-ignore-text">
              忽略此类后，这类事项不再进入清单。范围：
            </div>
            <div className="wp-ignore-actions">
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => {
                  setIgnoreOpen(false);
                  onIgnoreKind(detail.id, 'group');
                }}
              >
                只在这个群
              </button>
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => {
                  setIgnoreOpen(false);
                  onIgnoreKind(detail.id, 'account');
                }}
              >
                全部群
              </button>
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setIgnoreOpen(false)}>
                取消
              </button>
            </div>
          </div>
        ) : null}

        {!manual && <>
        <section className="wp-detail-section">
          <h3 className="wp-detail-h3">依据</h3>
          {detail.sources.length === 0 ? (
            <div className="wp-muted">没有可展示的原话</div>
          ) : (
            <ul className="wp-source-list">
              {detail.sources.map((s, i) => (
                <li key={`${s.msgDedupeKey}-${s.role}-${i}`} className="wp-source">
                  <span className="wp-source-role">{ROLE_LABEL[s.role] ?? s.role}</span>
                  <span className="wp-source-text">{s.quoteText ?? '（原文不可用）'}</span>
                  {s.sentAtUtc ? <span className="wp-source-time">{formatDateTime(s.sentAtUtc)}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="wp-detail-section">
          <h3 className="wp-detail-h3">原话</h3>
          {detail.messageChain.length === 0 ? (
            <div className="wp-muted">没有关联的原话</div>
          ) : (
            <ul className="wp-chain">
              {detail.messageChain.map((m) => (
                <li
                  key={m.id}
                  className={[
                    'wp-chain-item',
                    m.isSystem ? 'wp-chain-item--system' : '',
                    m.withdrawn ? 'wp-chain-item--withdrawn' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <span className="wp-chain-sender">{m.senderName ?? '未知发言人'}</span>
                  <span className="wp-chain-time">{formatDateTime(m.sentAtLocal)}</span>
                  <span className="wp-chain-text">
                    {m.withdrawn ? '（这条消息已被撤回）' : m.text}
                  </span>
                  {!m.textDecoded ? <span className="wp-tag wp-tag--muted">内容未能解析</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        </>}
        <section className="wp-detail-section">
          <h3 className="wp-detail-h3">变化</h3>
          {detail.events.length === 0 ? (
            <div className="wp-muted">暂无记录</div>
          ) : (
            <ul className="wp-events">
              {detail.events.map((e, i) => (
                <li key={`${e.kind}-${i}`} className="wp-event">
                  <span className="wp-event-kind">{EVENT_LABEL[e.kind] ?? e.kind}</span>
                  <span className="wp-event-time">{formatDateTime(e.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
