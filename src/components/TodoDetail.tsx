/**
 * 任务详情：
 * - 彻底取消显性线框容器与装饰性左侧彩条：原话与判断依据合并为单一排版时间线，
 *   以人名/时间 → 原话 → 改期/核实结论的自然文字层次呈现。
 * - 支持「查看前后消息」内联展开同群上下文。
 * - 支持「标为阻断下游（写清挡住了什么）」、「三选一转派」、「记下催办结果（保留最初约定与下次检查时间）」及「确认收齐」。
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpToLine,
  Copy,
  EyeOff,
  MessageSquareText,
  MoreHorizontal,
  PencilLine,
  Pin,
  PinOff,
  ShieldAlert,
  UserX,
  XCircle,
} from 'lucide-react';
import { LinkedArticle } from './ArticlesView';
import { useStore, type EditDraft } from '../state/store';
import type { MsgItem, TodoDetail as TodoDetailDto } from '../ipc/contract';
import { UI } from '../lib/labels';
import {
  formatDateTime,
  formatDue,
  formatOverdue,
  fromLocalInput,
  toIsoLocal,
  toLocalInput,
  tomorrowMorning,
} from '../lib/format';
import { writeClipboard } from '../lib/clipboard';
import { invokeCmd } from '../ipc/client';
import { patchTodoMeta, usePmStore } from '../lib/pmMeta';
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
  onTransferToFollowUp: (id: string, assignee: string, nextCheckAt?: string) => void;
  onDropTransfer: (id: string, assignee: string, reason?: string) => void;
  onRejectTransfer: (id: string) => void;
  onLogUrge: (id: string, note: string, newDueAt?: string, nextCheckAt?: string) => Promise<void>;
  onUpdate: (
    id: string,
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; note?: string; pinToTop?: boolean },
  ) => Promise<TodoDetailDto | null>;
}

const EVENT_LABEL: Record<string, string> = {
  created: '创建',
  reschedule: '改期',
  complete: '完成',
  undo: '撤销',
  reopen: '重新打开',
  close: '直接关闭',
  postpone: '设定提醒',
  notMine: '标为非我任务',
  ignoreKind: '忽略此类',
  revokeRule: '撤销规则',
  suspectDone: '群内提及已发（待核实）',
  suspectTransferred: '有人提出接手',
  acceptTransfer: '退出跟进',
  rejectTransfer: '确认仍由我负责',
  updated: '修改',
  done: '完成',
  closed: '关闭',
  update: '修改',
  pinNote: '钉成便签',
  unpinNote: '关闭便签',
  rebuiltMerge: '补建并入',
  archive: '移至回看',
};

interface UnifiedQuote {
  key: string;
  sender: string;
  timeText: string;
  text: string;
  outcome?: string;
  withdrawn?: boolean;
  isSystem?: boolean;
  undecoded?: boolean;
}

function buildUnifiedQuotes(detail: TodoDetailDto, evidenceUncertain?: string): UnifiedQuote[] {
  const result: UnifiedQuote[] = [];
  const usedSourceIndexes = new Set<number>();

  const rescheduleEvent = detail.events.find((e) => e.kind === 'reschedule');
  const reschedulePayload = rescheduleEvent?.payload as { from?: string; to?: string } | undefined;

  const outcomeForRole = (role: string): string | undefined => {
    if (role === 'reschedule') {
      if (reschedulePayload?.from && reschedulePayload?.to) {
        return `截止时间由 ${reschedulePayload.from} 改为 ${reschedulePayload.to}`;
      }
      return '以此确认改期';
    }
    if (role === 'completion') {
      return evidenceUncertain || '群内提及已发，未写明版本与收件人，仍待核实';
    }
    if (role === 'transfer') {
      const to = (detail.events.find((e) => e.kind === 'suspectTransferred')?.payload as { to?: string } | undefined)?.to;
      return to ? `${to} 提出接手，可转入「跟进」继续追踪` : '群内有人提出接手';
    }
    if (role === 'rebuilt') return '由本地历史原话补建';
    return undefined;
  };

  for (const m of detail.messageChain) {
    const matchedIdx = detail.sources.findIndex(
      (s, i) =>
        !usedSourceIndexes.has(i) &&
        (s.msgDedupeKey === `s:${m.id}` ||
          (s.quoteText && m.text && s.quoteText.trim() === m.text.trim())),
    );
    let outcome: string | undefined;
    if (matchedIdx >= 0) {
      usedSourceIndexes.add(matchedIdx);
      outcome = outcomeForRole(detail.sources[matchedIdx]!.role);
    }
    result.push({
      key: `msg-${m.id}`,
      sender: m.senderName ?? '未知发言人',
      timeText: formatDateTime(m.sentAtLocal),
      text: m.withdrawn ? '（这条消息已被撤回）' : m.text,
      outcome,
      withdrawn: m.withdrawn,
      isSystem: m.isSystem,
      undecoded: !m.textDecoded,
    });
  }

  // 未出现在 messageChain 的剩余来源补充进去，不重复
  detail.sources.forEach((s, i) => {
    if (usedSourceIndexes.has(i)) return;
    if (result.some((r) => r.text === s.quoteText)) return;
    result.push({
      key: `src-${s.msgDedupeKey}-${i}`,
      sender: detail.groupName || '群内原话',
      timeText: s.sentAtUtc ? formatDateTime(s.sentAtUtc) : '',
      text: s.quoteText ?? '（原文不可用）',
      outcome: outcomeForRole(s.role),
    });
  });

  return result;
}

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
  onTransferToFollowUp,
  onDropTransfer,
  onRejectTransfer,
  onLogUrge,
  onUpdate,
}: TodoDetailProps): React.ReactElement {
  const pm = usePmStore();
  const meta = pm.todos[detail.id];
  const manual = detail.origin === 'manual';
  const isFollow = detail.bucket === 'followUp' || detail.ownerKind === 'other';
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyTip, setCopyTip] = useState<string | null>(null);
  const { state, dispatch } = useStore();
  const edit = state.editDrafts[detail.id];
  const [saving, setSaving] = useState(false);
  const [ignoreOpen, setIgnoreOpen] = useState(false);

  // 阻断下游编辑
  const [blockingOpen, setBlockingOpen] = useState(false);
  const [blockingReason, setBlockingReason] = useState(meta?.blocking?.reason ?? '');

  // 记下催办结果
  const [urgeOpen, setUrgeOpen] = useState(false);
  const [urgeNote, setUrgeNote] = useState('');
  const [urgeNewDue, setUrgeNewDue] = useState('');
  const [urgeNextCheck, setUrgeNextCheck] = useState('');
  const [urgeSaving, setUrgeSaving] = useState(false);

  // 查看前后消息
  const [contextOpen, setContextOpen] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextMsgs, setContextMsgs] = useState<MsgItem[]>([]);

  // 转派输入
  const suggestedAssignee = meta?.handoff?.assignee || meta?.suggestedAssignee || '小王';
  const [transferAssignee, setTransferAssignee] = useState(suggestedAssignee);
  const [transferCheck, setTransferCheck] = useState('');
  const [dropReason, setDropReason] = useState('');

  const setEdit = (draft: EditDraft | null) => dispatch({ type: 'setEditDraft', id: detail.id, draft });
  const beginEdit = () => {
    const { title, dueAtLocal, dueHasClock } = detail;
    setEdit({
      title,
      due: toLocalInput(dueAtLocal),
      hasClock: dueHasClock,
      note: detail.actionText ?? '',
      initial: { title, dueAtLocal, dueHasClock, actionText: detail.actionText },
    });
  };

  const overdueText = formatOverdue(detail.overdueMinutes);
  const dueText = formatDue(detail.dueAtLocal, detail.dueHasClock);
  const originalDueText =
    meta?.originalDueAt && meta.originalDueAt !== detail.dueAtLocal
      ? formatDue(meta.originalDueAt, true)
      : '';
  const remindIso = meta?.nextCheckAt || detail.postponeUntil;
  const hasFutureRemind = !!remindIso && Date.parse(remindIso) > Date.now();
  const isDone = detail.status === 'done' || detail.status === 'closed' || detail.status === 'archived';
  const more = React.useRef<HTMLDialogElement>(null);
  const withdrawn = detail.messageChain.filter((m) => m.withdrawn);
  const unifiedQuotes = useMemo(
    () => buildUnifiedQuotes(detail, meta?.evidenceUncertain),
    [detail, meta?.evidenceUncertain],
  );

  React.useEffect(() => {
    if (!copyTip) return;
    const timer = setTimeout(() => setCopyTip(null), 2600);
    return () => clearTimeout(timer);
  }, [copyTip]);

  const copy = async (kind: 'group' | 'urge'): Promise<void> => {
    try {
      const res = await invokeCmd('todo_canned_text', { id: detail.id, kind });
      const ok = await writeClipboard(res.text);
      if (ok && kind === 'urge') {
        patchTodoMeta(detail.id, { lastCopiedUrgeAt: new Date().toISOString() });
        setCopyTip('已复制催办语（仅复制，未记为已催）');
      } else {
        setCopyTip(ok ? UI.copied : UI.copyFailed);
      }
    } catch {
      setCopyTip(UI.copyFailed);
    }
  };

  const toggleContextMessages = async () => {
    if (contextOpen) {
      setContextOpen(false);
      return;
    }
    setContextOpen(true);
    if (!detail.groupId || contextMsgs.length) return;
    setContextLoading(true);
    try {
      const res = await invokeCmd('msg_search', { groupId: detail.groupId, limit: 20 });
      setContextMsgs([...res.items].reverse());
    } catch {
      setContextMsgs([]);
    } finally {
      setContextLoading(false);
    }
  };

  const conflict =
    edit &&
    (edit.initial.title !== detail.title ||
      (manual && edit.initial.actionText !== detail.actionText) ||
      edit.initial.dueAtLocal !== detail.dueAtLocal ||
      edit.initial.dueHasClock !== detail.dueHasClock);

  const saveEdit = async () => {
    if (!edit || saving || conflict || !edit.title.trim()) return;
    const patch: { note?: string; title?: string; dueAtLocal?: string; dueHasClock?: boolean } = {};
    if (manual && !detail.sources.length && edit.note !== (detail.actionText ?? '')) patch.note = edit.note.trim();
    if (edit.title.trim() !== detail.title) patch.title = edit.title.trim();
    if (edit.due !== toLocalInput(detail.dueAtLocal) || edit.hasClock !== detail.dueHasClock) {
      patch.dueAtLocal = fromLocalInput(edit.due) ?? '';
      patch.dueHasClock = !!edit.due && edit.hasClock;
    }
    if (!Object.keys(patch).length) {
      setEdit(null);
      return;
    }
    setSaving(true);
    try {
      if (await onUpdate(detail.id, patch)) setEdit(null);
    } finally {
      setSaving(false);
    }
  };

  const submitUrge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urgeNote.trim() || urgeSaving) return;
    setUrgeSaving(true);
    try {
      await onLogUrge(
        detail.id,
        urgeNote.trim(),
        urgeNewDue ? fromLocalInput(urgeNewDue) : undefined,
        urgeNextCheck ? fromLocalInput(urgeNextCheck) : undefined,
      );
      setUrgeNote('');
      setUrgeNewDue('');
      setUrgeNextCheck('');
      setUrgeOpen(false);
    } finally {
      setUrgeSaving(false);
    }
  };

  const ownerLine = [
    detail.groupName || (manual ? '本机待办' : ''),
    meta?.versionTag ?? '',
    meta?.handoff?.mode === 'dropped'
      ? `${meta.handoff.assignee}接手（已退出跟进）`
      : detail.ownerKind === 'unknown'
        ? '负责人待确认'
        : detail.ownerName
          ? isFollow
            ? `等 ${detail.ownerName} 交付`
            : `${detail.ownerName}负责`
          : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className="wp-detail"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && ignoreOpen) {
          e.stopPropagation();
          setIgnoreOpen(false);
        }
      }}
    >
      <div className="wp-detail-head">
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={onBack}>
          <ArrowLeft aria-hidden="true" size={14} />
          {UI.backToList}
        </button>
        {!edit && (
          <button
            type="button"
            className="wp-icon-btn"
            aria-label="更多操作"
            aria-haspopup="menu"
            onClick={() => more.current?.showModal()}
          >
            <MoreHorizontal aria-hidden="true" size={16} />
          </button>
        )}
        <dialog
          ref={more}
          className="wp-more"
          aria-label="更多操作"
          onClick={(e) => {
            const target = e.target as Element;
            if (target.closest('button')) {
              more.current?.close();
              return;
            }
            if (e.target !== e.currentTarget) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
              more.current?.close();
            }
          }}
        >
          {!edit && (
            <button type="button" className="wp-menu-item" onClick={beginEdit}>
              <PencilLine aria-hidden="true" size={14} />
              修改标题或时间
            </button>
          )}
          {!isDone && (
            <button
              type="button"
              className="wp-menu-item"
              onClick={() => {
                setBlockingReason(meta?.blocking?.reason ?? '');
                setBlockingOpen(true);
              }}
            >
              <ShieldAlert aria-hidden="true" size={14} />
              {meta?.blocking?.active ? '修改阻断说明' : '标为阻断下游交付'}
            </button>
          )}
          {!manual && (
            <button
              type="button"
              className="wp-menu-item"
              disabled={saving}
              onClick={() => onPinNote(detail.id, !detail.pinnedNote)}
            >
              {detail.pinnedNote ? <PinOff aria-hidden="true" size={14} /> : <Pin aria-hidden="true" size={14} />}
              {detail.pinnedNote ? UI.unpinNote : UI.pinNote}
            </button>
          )}
          {!manual && (
            <button type="button" className="wp-menu-item" onClick={() => void copy('group')}>
              <Copy aria-hidden="true" size={14} />
              {UI.copyGroupName}
            </button>
          )}
          {!isDone ? (
            <button
              type="button"
              className="wp-menu-item"
              onClick={() => onUpdate(detail.id, { pinToTop: true })}
            >
              <ArrowUpToLine aria-hidden="true" size={14} />
              {detail.bucket === 'earlier' ? '放回首屏' : '移到最前'}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button type="button" className="wp-menu-item" onClick={() => onNotMine(detail.id)}>
              <UserX aria-hidden="true" size={14} />
              {UI.notMine}
            </button>
          ) : null}
          {!isDone && !manual ? (
            <button type="button" className="wp-menu-item" onClick={() => setIgnoreOpen((v) => !v)}>
              <EyeOff aria-hidden="true" size={14} />
              {UI.ignoreKind}
            </button>
          ) : null}
          {!isDone && (
            <>
              <div className="wp-menu-sep" />
              <button
                type="button"
                className="wp-menu-item wp-menu-item--danger"
                onClick={() => onClose(detail.id)}
              >
                <XCircle aria-hidden="true" size={14} />
                {UI.closeDirect}
              </button>
            </>
          )}
        </dialog>
      </div>

      <div className="wp-detail-body">
        {withdrawn.length > 0 && (
          <div className="wp-banner wp-banner--warn">有消息已撤回，请回微信核对其余原话。</div>
        )}

        {edit ? (
          <form
            className="wp-detail-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void saveEdit();
            }}
          >
            <input
              autoFocus
              required
              readOnly={saving}
              className="wp-input"
              value={edit.title}
              maxLength={120}
              aria-label="标题"
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) e.stopPropagation();
              }}
            />
            <div className="wp-detail-edit-row">
              <input
                type="date"
                readOnly={saving}
                className="wp-input"
                value={edit.due.slice(0, 10)}
                onChange={(e) =>
                  setEdit({
                    ...edit,
                    due: e.target.value ? e.target.value + (edit.due.slice(10) || 'T00:00') : '',
                    hasClock: !!e.target.value && edit.hasClock,
                  })
                }
                aria-label="截止日期"
              />
              <input
                type="time"
                disabled={!edit.due || saving}
                className="wp-input"
                value={edit.hasClock ? edit.due.slice(11, 16) : ''}
                onChange={(e) =>
                  setEdit({
                    ...edit,
                    due: edit.due.slice(0, 10) + 'T' + (e.target.value || '00:00'),
                    hasClock: !!e.target.value,
                  })
                }
                aria-label="截止时间（可选）"
              />
            </div>
            {manual && !detail.sources.length && (
              <textarea
                className="wp-input"
                rows={3}
                readOnly={saving}
                aria-label="备注"
                placeholder="补充备注"
                value={edit.note}
                onChange={(e) => setEdit({ ...edit, note: e.currentTarget.value })}
              />
            )}
            {conflict && (
              <div className="wp-error" role="alert">
                任务有更新。请先复制草稿，再取消修改查看最新内容。
              </div>
            )}
            <div className="wp-detail-edit-actions">
              <button
                type="button"
                disabled={saving}
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => setEdit(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="wp-btn wp-btn--primary wp-btn--tiny"
                disabled={saving || !!conflict || !edit.title.trim()}
              >
                保存
              </button>
            </div>
          </form>
        ) : (
          <>
            <h2 className="wp-detail-title" title={detail.title}>
              {detail.title}
            </h2>
            {/* 精简两层信息：群名 · 负责人，下方紧跟时间与关键异常，不堆砌杂乱标签 */}
            {ownerLine && <div className="wp-detail-byline">{ownerLine}</div>}
            <div className="wp-detail-schedule">
              {!isDone && overdueText && <span className="wp-signal wp-signal--danger">{overdueText}</span>}
              {dueText && (
                <span className="wp-detail-time">
                  {isFollow ? `约定交付：${dueText}` : `截止：${dueText}`}
                </span>
              )}
              {originalDueText && (
                <span className="wp-detail-time wp-detail-time--muted">最初约定：{originalDueText}</span>
              )}
              {!dueText && detail.dueRaw && !meta?.remindOnly && (
                <span className="wp-detail-time wp-detail-time--muted">原话时间：{detail.dueRaw}</span>
              )}
              {hasFutureRemind && remindIso && !isDone && (
                <span className="wp-signal wp-signal--accent">
                  {isFollow ? `下次检查：${formatDateTime(remindIso)}` : `提醒时间：${formatDateTime(remindIso)}`}
                </span>
              )}
              {manual && !hasFutureRemind && !dueText && !isDone && (
                <span className="wp-detail-time wp-detail-time--muted">未设截止 · 未设提醒</span>
              )}
              {manual && meta?.remindOnly && hasFutureRemind && !dueText && (
                <span className="wp-detail-time wp-detail-time--muted">仅设提醒（未作交付截止）</span>
              )}
            </div>

            {meta?.blocking?.active && !isDone && (
              <div className="wp-detail-callout wp-detail-callout--danger">
                <ShieldAlert aria-hidden="true" size={14} />
                <span>挡住下一步交付：{meta.blocking.reason || '已标为阻断'}</span>
                <button
                  type="button"
                  className="wp-text-act"
                  onClick={() => {
                    setBlockingReason(meta.blocking?.reason ?? '');
                    setBlockingOpen(true);
                  }}
                >
                  修改
                </button>
              </div>
            )}

            {detail.status === 'suspectDone' && (
              <div className="wp-detail-callout wp-detail-callout--warn">
                <span>
                  {meta?.evidenceUncertain || '群内有人提及已发，但未明确版本与收件人，客户版仍待核实。'}
                </span>
              </div>
            )}

            {isDone && meta?.handoff?.mode === 'dropped' && (
              <div className="wp-detail-callout">
                <span>
                  接手人：{meta.handoff.assignee} · 退出原因：{meta.handoff.reason || '本人不再跟进（项目是否完成另算）'}
                </span>
              </div>
            )}
          </>
        )}

        {/* 阻断说明编辑 */}
        {blockingOpen && !edit && (
          <form
            className="wp-inline-panel"
            onSubmit={(e) => {
              e.preventDefault();
              patchTodoMeta(detail.id, {
                blocking: { active: true, reason: blockingReason.trim() || '挡住下一步交付' },
              });
              setBlockingOpen(false);
            }}
          >
            <label className="wp-field-label">写清这件事挡住了哪一步交付</label>
            <input
              autoFocus
              className="wp-input wp-input--tiny"
              value={blockingReason}
              onChange={(e) => setBlockingReason(e.target.value)}
              placeholder="例如：挡住下周二正式签约与首期回款"
              maxLength={80}
            />
            <div className="wp-inline-panel-acts">
              {meta?.blocking?.active && (
                <button
                  type="button"
                  className="wp-text-act"
                  onClick={() => {
                    patchTodoMeta(detail.id, { blocking: { active: false, reason: '' } });
                    setBlockingOpen(false);
                  }}
                >
                  取消阻断标记
                </button>
              )}
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setBlockingOpen(false)}>
                关闭
              </button>
              <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny">
                保存阻断
              </button>
            </div>
          </form>
        )}

        {/* 疑似已转派：详情内同样支持明确三选一 */}
        {detail.status === 'suspectTransferred' && !edit && (
          <section className="wp-inline-panel" aria-label="转派确认">
            <div className="wp-detail-h3">有人提出接手，请选择你的跟进方式</div>
            <div className="wp-transfer-inline-row">
              <label className="wp-transfer-field">
                <span>接手人</span>
                <input
                  className="wp-input wp-input--tiny"
                  value={transferAssignee}
                  onChange={(e) => setTransferAssignee(e.target.value)}
                />
              </label>
              <label className="wp-transfer-field">
                <span>下次检查（可选）</span>
                <input
                  type="datetime-local"
                  className="wp-input wp-input--tiny"
                  value={transferCheck}
                  onChange={(e) => setTransferCheck(e.target.value)}
                />
              </label>
            </div>
            <div className="wp-transfer-choices">
              <button
                type="button"
                className="wp-btn wp-btn--primary wp-btn--tiny"
                onClick={() =>
                  onTransferToFollowUp(
                    detail.id,
                    transferAssignee,
                    transferCheck ? fromLocalInput(transferCheck) : undefined,
                  )
                }
              >
                交给{transferAssignee || '对方'}，我继续跟进
              </button>
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => onRejectTransfer(detail.id)}
              >
                还是我负责
              </button>
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => onDropTransfer(detail.id, transferAssignee, dropReason)}
              >
                我不再跟进
              </button>
            </div>
            <input
              className="wp-input wp-input--tiny"
              value={dropReason}
              onChange={(e) => setDropReason(e.target.value)}
              placeholder="若选择「我不再跟进」，可写退出原因（留空则记录已转交）"
            />
          </section>
        )}

        {!edit && (
          <>
            <LinkedArticle detail={detail} />
            <div className="wp-detail-actions">
              {!isDone ? (
                <button
                  type="button"
                  className="wp-btn wp-btn--primary"
                  onClick={() => onComplete(detail.id)}
                >
                  {isFollow ? '确认收齐' : detail.status === 'suspectDone' ? UI.confirmDone : UI.done}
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
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost"
                      aria-expanded={menuOpen}
                      onClick={() => setMenuOpen((v) => !v)}
                    >
                      {isFollow ? '下次检查' : UI.postpone}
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
                  {!manual && (
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost wp-btn--tiny"
                      onClick={() => void copy('urge')}
                    >
                      {UI.copyUrge}
                    </button>
                  )}
                  {!manual && (
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost wp-btn--tiny"
                      aria-expanded={urgeOpen}
                      onClick={() => setUrgeOpen((v) => !v)}
                    >
                      记下催办结果
                    </button>
                  )}
                  {manual && (
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost wp-btn--tiny"
                      onClick={() => onPinNote(detail.id, !detail.pinnedNote)}
                    >
                      {detail.pinnedNote ? <PinOff aria-hidden="true" size={14} /> : <Pin aria-hidden="true" size={14} />}
                      {detail.pinnedNote ? UI.unpinNote : UI.pinNote}
                    </button>
                  )}
                </>
              ) : null}
            </div>

            {copyTip && (
              <span className="wp-copy-tip" role="status">
                {copyTip}
              </span>
            )}

            {/* 轻量「记下催办结果」：独立保留新约定交付时间与下次检查时间，保留最初承诺 */}
            {urgeOpen && !isDone && (
              <form className="wp-inline-panel" onSubmit={submitUrge}>
                <div className="wp-detail-h3">记下本次催办结果（只复制文案不算已催过）</div>
                <input
                  autoFocus
                  className="wp-input wp-input--tiny"
                  value={urgeNote}
                  onChange={(e) => setUrgeNote(e.target.value)}
                  placeholder="例如：已催，改到 15:00，15:30 再查"
                  maxLength={120}
                  required
                />
                <div className="wp-transfer-inline-row">
                  <label className="wp-transfer-field">
                    <span>新约定交付（可选，保留原承诺）</span>
                    <input
                      type="datetime-local"
                      className="wp-input wp-input--tiny"
                      value={urgeNewDue}
                      onChange={(e) => setUrgeNewDue(e.target.value)}
                    />
                  </label>
                  <label className="wp-transfer-field">
                    <span>下次检查提醒（可选）</span>
                    <input
                      type="datetime-local"
                      className="wp-input wp-input--tiny"
                      value={urgeNextCheck}
                      onChange={(e) => setUrgeNextCheck(e.target.value)}
                    />
                  </label>
                </div>
                <div className="wp-inline-panel-acts">
                  <button
                    type="button"
                    className="wp-text-act"
                    onClick={() => {
                      const check = toIsoLocal(new Date(Date.now() + 30 * 60_000));
                      setUrgeNextCheck(toLocalInput(check));
                    }}
                  >
                    30 分钟后再查
                  </button>
                  <button
                    type="button"
                    className="wp-text-act"
                    onClick={() => {
                      const d = tomorrowMorning(new Date());
                      d.setMinutes(30);
                      setUrgeNextCheck(toLocalInput(toIsoLocal(d)));
                    }}
                  >
                    明早 09:30 查
                  </button>
                  <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setUrgeOpen(false)}>
                    取消
                  </button>
                  <button
                    type="submit"
                    className="wp-btn wp-btn--primary wp-btn--tiny"
                    disabled={urgeSaving || !urgeNote.trim()}
                  >
                    保存催办记录
                  </button>
                </div>
              </form>
            )}

            {ignoreOpen ? (
              <div className="wp-ignore-confirm">
                <div className="wp-ignore-text">忽略此类后，这类事项不再进入清单。范围：</div>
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
                  <button
                    type="button"
                    className="wp-btn wp-btn--ghost wp-btn--tiny"
                    onClick={() => setIgnoreOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}
          </>
        )}

        {/* 催办与跟进记录 */}
        {meta?.urgeLogs && meta.urgeLogs.length > 0 && (
          <section className="wp-detail-section">
            <h3 className="wp-detail-h3">催办记录</h3>
            <ul className="wp-quote-stream">
              {meta.urgeLogs.map((log) => (
                <li key={log.id} className="wp-quote-entry">
                  <div className="wp-quote-head">
                    <span className="wp-quote-sender">已催办</span>
                    <span className="wp-quote-time">{formatDateTime(log.at)}</span>
                  </div>
                  <div className="wp-quote-body selectable">{log.note}</div>
                  {(log.newDueAt || log.nextCheckAt) && (
                    <div className="wp-quote-outcome">
                      {[
                        log.newDueAt ? `交付改至 ${formatDateTime(log.newDueAt)}` : '',
                        log.nextCheckAt ? `下次检查 ${formatDateTime(log.nextCheckAt)}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* 手工备注 */}
        {manual && !edit && (
          <section className="wp-detail-section">
            <h3 className="wp-detail-h3">{unifiedQuotes.length ? '关联原话' : '备注'}</h3>
            {detail.actionText && <div className="wp-quote-body selectable">{detail.actionText}</div>}
            {!detail.sources.length && (
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={beginEdit}>
                <PencilLine aria-hidden="true" size={13} />
                {detail.actionText ? '编辑备注' : '添加备注'}
              </button>
            )}
          </section>
        )}

        {/* 合并后的「群内原话与依据」：纯排版层次（零线框、零左侧彩条、零重复） */}
        {!manual && (
          <section className="wp-detail-section">
            <div className="wp-detail-section-head">
              <h3 className="wp-detail-h3">群内原话与依据</h3>
              {detail.groupId && (
                <button
                  type="button"
                  className="wp-text-act"
                  onClick={() => void toggleContextMessages()}
                >
                  <MessageSquareText aria-hidden="true" size={13} />
                  {contextOpen ? '收起前后消息' : '查看前后消息'}
                </button>
              )}
            </div>
            {unifiedQuotes.length === 0 ? (
              <div className="wp-muted">没有关联的原话</div>
            ) : (
              <ul className="wp-quote-stream">
                {unifiedQuotes.map((q) => (
                  <li
                    key={q.key}
                    className={[
                      'wp-quote-entry',
                      q.isSystem ? 'wp-quote-entry--system' : '',
                      q.withdrawn ? 'wp-quote-entry--withdrawn' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <div className="wp-quote-head">
                      <span className="wp-quote-sender">{q.sender}</span>
                      {q.timeText && <span className="wp-quote-time">{q.timeText}</span>}
                    </div>
                    <div className="wp-quote-body selectable">{q.text}</div>
                    {q.outcome && <div className="wp-quote-outcome">{q.outcome}</div>}
                    {q.undecoded && <div className="wp-quote-outcome">内容未能解析</div>}
                  </li>
                ))}
              </ul>
            )}

            {contextOpen && (
              <div className="wp-context-thread" aria-label="同群前后消息">
                <div className="wp-context-title">同群前后消息（{detail.groupName}）</div>
                {contextLoading ? (
                  <div className="wp-muted">正在读取上下文…</div>
                ) : contextMsgs.length === 0 ? (
                  <div className="wp-muted">本机暂无更多同群上下文记录</div>
                ) : (
                  <ul className="wp-quote-stream wp-quote-stream--compact">
                    {contextMsgs.map((m) => {
                      const hit = detail.messageChain.some((c) => c.id === m.id);
                      return (
                        <li
                          key={m.id}
                          className={`wp-quote-entry ${hit ? 'wp-quote-entry--match' : ''}`}
                        >
                          <div className="wp-quote-head">
                            <span className="wp-quote-sender">{m.senderName ?? '群成员'}</span>
                            <span className="wp-quote-time">{formatDateTime(m.sentAtLocal)}</span>
                          </div>
                          <div className="wp-quote-body selectable">{m.text}</div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}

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
