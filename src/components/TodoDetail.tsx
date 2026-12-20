import { LinkedArticle } from './ArticlesView';
/**
 * 任务详情（留在面板内）：行动、时效、来源、判定依据、原话与变化、纠偏动作。
 *
 * 动作：完成 / 撤销 / 重新打开 / 直接关闭 / 一键推迟 / 非我任务 / 忽略此类 /
 *      复制群名 / 复制催办语 / 钉成便签 / 放回首屏。
 */

import React, { useState } from 'react';
import { ArrowLeft, ArrowUpToLine, ChevronRight, Copy, EyeOff, MoreHorizontal, PencilLine, Pin, PinOff, UserX, XCircle } from 'lucide-react';
import { useStore, type EditDraft } from '../state/store';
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
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; note?: string; pinToTop?: boolean },
  ) => Promise<TodoDetailDto | null>;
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
  archive: '移至回看',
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
  const { state, dispatch } = useStore();
  const edit = state.editDrafts[detail.id];
  const [saving, setSaving] = useState(false);
  const setEdit = (draft: EditDraft | null) => dispatch({ type: 'setEditDraft', id: detail.id, draft });
  const beginEdit = () => {
    const { title, dueAtLocal, dueHasClock } = detail;
    setEdit({ title, due: toLocalInput(dueAtLocal), hasClock: dueHasClock,
      note: detail.actionText ?? '', initial: { title, dueAtLocal, dueHasClock, actionText: detail.actionText } });
  };
  const [ignoreOpen, setIgnoreOpen] = useState(false);

  const overdueText = formatOverdue(detail.overdueMinutes);
  const dueText = formatDue(detail.dueAtLocal, detail.dueHasClock);
  const isDone = detail.status === 'done' || detail.status === 'closed' || detail.status === 'archived';

  const more = React.useRef<HTMLDialogElement>(null);
  const withdrawn = detail.messageChain.filter(m => m.withdrawn);
  const sources = detail.sources.filter(source => !withdrawn.some(m =>
    source.msgDedupeKey === 's:' + m.id ||
    (source.sentAtUtc && Date.parse(source.sentAtUtc) === Date.parse(m.sentAtLocal) &&
      (!m.text || !source.quoteText || m.text === source.quoteText))));
  React.useEffect(() => {
    if (!copyTip) return;
    const timer = setTimeout(() => setCopyTip(null), 1800);
    return () => clearTimeout(timer);
  }, [copyTip]);

  const copy = async (kind: 'group' | 'urge'): Promise<void> => {
    try {
      const res = await invokeCmd('todo_canned_text', { id: detail.id, kind });
      const ok = await writeClipboard(res.text);
      setCopyTip(ok ? UI.copied : UI.copyFailed);
    } catch {
      setCopyTip(UI.copyFailed);
    }

  };

  const conflict = edit && (edit.initial.title !== detail.title || (manual && edit.initial.actionText !== detail.actionText) ||
    edit.initial.dueAtLocal !== detail.dueAtLocal || edit.initial.dueHasClock !== detail.dueHasClock);
  const saveEdit = async () => {
    if (!edit || saving || conflict || !edit.title.trim()) return;
    const patch: { note?: string; title?: string; dueAtLocal?: string; dueHasClock?: boolean } = {};
    if (manual && !detail.sources.length && edit.note !== (detail.actionText ?? '')) patch.note = edit.note.trim();
    if (edit.title.trim() !== detail.title) patch.title = edit.title.trim();
    if (edit.due !== toLocalInput(detail.dueAtLocal) || edit.hasClock !== detail.dueHasClock) {
      patch.dueAtLocal = fromLocalInput(edit.due) ?? '';
      patch.dueHasClock = !!edit.due && edit.hasClock;
    }
    if (!Object.keys(patch).length) { setEdit(null); return; }
    setSaving(true);
    try {
      if (await onUpdate(detail.id, patch)) setEdit(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="wp-detail" onKeyDown={e => {
      if (e.key === 'Escape' && ignoreOpen) { e.stopPropagation(); setIgnoreOpen(false); }
    }}>
      <div className="wp-detail-head">
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={14} />{UI.backToList}
        </button>
        {!edit && <button type="button" className="wp-icon-btn" aria-label="更多操作" aria-haspopup="menu" onClick={() => more.current?.showModal()}><MoreHorizontal aria-hidden="true" size={16} /></button>}
        <dialog ref={more} className="wp-more" aria-label="更多操作" onClick={e => {
          const target = e.target as Element;
          if (target.closest('button')) { more.current?.close(); return; }
          if (e.target !== e.currentTarget) return;
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) more.current?.close();
        }}>
          {!edit && <button type="button" className="wp-menu-item" onClick={beginEdit}>
            <PencilLine aria-hidden="true" size={14} />修改
          </button>}
          {!manual && <button
            type="button"
            className="wp-menu-item"
            disabled={saving} onClick={() => onPinNote(detail.id, !detail.pinnedNote)}
          >
            {detail.pinnedNote ? <PinOff aria-hidden="true" size={14}/> : <Pin aria-hidden="true" size={14}/>}{detail.pinnedNote ? UI.unpinNote : UI.pinNote}
          </button>}
          {!manual && <button type="button" className="wp-menu-item" onClick={() => void copy('group')}>
            <Copy aria-hidden="true" size={14} />{UI.copyGroupName}
          </button>}
          {!isDone ? (
            <button
              type="button"
              className="wp-menu-item"
              onClick={() => onUpdate(detail.id, { pinToTop: true })}
            >
              <ArrowUpToLine aria-hidden="true" size={14} />{detail.bucket === 'earlier' ? '放回首屏' : '移到最前'}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button type="button" className="wp-menu-item" onClick={() => onNotMine(detail.id)}>
              <UserX aria-hidden="true" size={14} />{UI.notMine}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button
              type="button"
              className="wp-menu-item"
              onClick={() => setIgnoreOpen((v) => !v)}
            >
              <EyeOff aria-hidden="true" size={14} />{UI.ignoreKind}
            </button>
          ) : null}
          {!isDone && <>
            <div className="wp-menu-sep" />
            <button type="button" className="wp-menu-item wp-menu-item--danger" onClick={() => onClose(detail.id)}>
              <XCircle aria-hidden="true" size={14} />{UI.closeDirect}
            </button>
          </>}
        </dialog>
      </div>

      <div className="wp-detail-body">
        {withdrawn.length > 0 && <div className="wp-banner wp-banner--warn">有消息已撤回，请回微信核对其余原话。</div>}
        {edit ? (
          <form className="wp-detail-edit" onSubmit={e => {e.preventDefault(); void saveEdit();}}>
            <input autoFocus required readOnly={saving} className="wp-input" value={edit.title}
              maxLength={120} aria-label="标题" onChange={e => setEdit({...edit, title:e.target.value})}
              onKeyDown={e => {if (e.nativeEvent.isComposing || e.keyCode === 229) e.stopPropagation();}} />
            <div className="wp-detail-edit-row">
              <input type="date" readOnly={saving} className="wp-input" value={edit.due.slice(0,10)}
                onChange={e => setEdit({...edit, due:e.target.value ? e.target.value + (edit.due.slice(10) || 'T00:00') : '', hasClock:!!e.target.value && edit.hasClock})} aria-label="截止日期"/>
              <input type="time" disabled={!edit.due || saving} className="wp-input" value={edit.hasClock ? edit.due.slice(11,16) : ''}
                onChange={e => setEdit({...edit, due:edit.due.slice(0,10)+'T'+(e.target.value || '00:00'), hasClock:!!e.target.value})} aria-label="截止时间（可选）"/>
            </div>
            {manual && !detail.sources.length && <textarea className="wp-input" rows={3} readOnly={saving}
              aria-label="备注" placeholder="补充备注" value={edit.note}
              onChange={e => setEdit({...edit, note:e.currentTarget.value})}/>}
            {conflict && <div className="wp-error" role="alert">任务有更新。请先复制草稿，再取消修改查看最新内容。</div>}
            <div className="wp-detail-edit-actions">
              <button type="button" disabled={saving} className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setEdit(null)}>取消</button>
              <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny" disabled={saving || !!conflict || !edit.title.trim()}>保存</button>
            </div>
          </form>
        ) : (
          <h2 className="wp-detail-title" title={detail.title}>
            {detail.title}
          </h2>
        )}

        <div className="wp-detail-tags">
          {!isDone && overdueText ? <span className="wp-tag wp-tag--danger">{overdueText}</span> : null}
          {dueText ? <span className="wp-tag wp-tag--time">{dueText}</span> : null}
          {!dueText && detail.dueRaw ? (
            <span className="wp-tag wp-tag--muted">原话：{detail.dueRaw}</span>
          ) : null}
          {manual && <>
            <span className="wp-tag wp-tag--origin">手工待办</span>
            {!dueText && <span className="wp-tag wp-tag--muted">未设截止时间</span>}
            {!isDone && !detail.postponeUntil && !dueText && <span className="wp-tag wp-tag--muted">未设提醒</span>}
          </>}
          {!manual && <span className="wp-tag wp-tag--origin">{ORIGIN_LABEL[detail.origin]}</span>}
          {detail.postponeUntil && Date.parse(detail.postponeUntil) > Date.now() && !isDone && <span className="wp-tag wp-tag--origin">提醒 {formatDateTime(detail.postponeUntil)}</span>}
          {STATUS_LABEL[detail.status] ? (
            <span className="wp-tag wp-tag--status">{STATUS_LABEL[detail.status]}</span>
          ) : null}
          {!manual && detail.origin !== 'rebuilt' && !detail.modelConfirmed ? <span className="wp-tag wp-tag--muted">{UI.unconfirmed}</span> : null}
          {detail.groupName ? <span className="wp-tag wp-tag--muted">{detail.groupName}</span> : null}
          {detail.ownerName ? <span className="wp-tag wp-tag--muted">负责人：{detail.ownerName}</span> : null}
        </div>

        {!edit && <>
        {/* 主操作区 */}
        <LinkedArticle detail={detail}/>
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
                <button type="button" className="wp-btn wp-btn--ghost" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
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
              {manual && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => onPinNote(detail.id, !detail.pinnedNote)}>
                {detail.pinnedNote ? <PinOff aria-hidden="true" size={14}/> : <Pin aria-hidden="true" size={14}/>}
                {detail.pinnedNote ? UI.unpinNote : UI.pinNote}
              </button>}
              {!manual && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void copy('urge')}>
            {UI.copyUrge}
          </button>}
            </>
          ) : null}
        </div>

        {copyTip && <span className="wp-copy-tip" role="status">{copyTip}</span>}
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

        </>}
        {manual && !edit && <section className="wp-detail-section">
          <h3 className="wp-detail-h3">{sources.length ? '群内原话' : '备注'}</h3>
          <div className="wp-muted selectable">{detail.actionText}</div>
          {!detail.sources.length && <button type="button" className="wp-btn wp-btn--tiny" onClick={beginEdit}>
            <PencilLine aria-hidden="true" size={13}/>{detail.actionText ? '编辑备注' : '添加备注'}
          </button>}
          {!!sources.length && <ul className="wp-source-list">
            {sources.map(s => <li key={s.msgDedupeKey} className="wp-source">
              <span className="wp-source-role">{ROLE_LABEL[s.role] ?? s.role}</span>
              <span className="wp-source-text selectable">{s.quoteText ?? '备份不包含原话'}</span>
              {s.sentAtUtc && <span className="wp-source-time">{formatDateTime(s.sentAtUtc)}</span>}
            </li>)}
          </ul>}
        </section>}
        {!manual && <>
        <section className="wp-detail-section">
          <h3 className="wp-detail-h3">群内原话</h3>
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
                  <span className="wp-chain-text selectable">
                    {m.withdrawn ? '（这条消息已被撤回）' : m.text}
                  </span>
                  {!m.textDecoded ? <span className="wp-tag wp-tag--muted">内容未能解析</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <details className="wp-detail-section wp-detail-details" open={!detail.messageChain.length}>
          <summary className="wp-detail-h3"><ChevronRight aria-hidden="true" size={14} className="wp-summary-chevron" />判断依据</summary>
          {sources.length === 0 ? (
            <div className="wp-muted">没有可展示的原话</div>
          ) : (
            <ul className="wp-source-list">
              {sources.map((s, i) => (
                <li key={`${s.msgDedupeKey}-${s.role}-${i}`} className="wp-source">
                  <span className="wp-source-role">{ROLE_LABEL[s.role] ?? s.role}</span>
                  <span className="wp-source-text selectable">{s.quoteText ?? '（原文不可用）'}</span>
                  {s.sentAtUtc ? <span className="wp-source-time">{formatDateTime(s.sentAtUtc)}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </details>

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
