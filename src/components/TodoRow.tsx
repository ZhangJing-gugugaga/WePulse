/**
 * 单行待办：
 * - 极简与详细视图均保留「群名 · 负责人」与时间识别，绝不隐藏项目归属导致同名任务难以分辨。
 * - 零显性线框、零悬停位移缩放（文字和数字原地不动）。
 * - 疑似转派提供三选一：交给接手人继续跟进 / 还是我负责 / 不再跟进。
 * - 证据不足的疑似完成明确写清「有人说已发，待核实」，不误导为已交付。
 */

import React, { useState } from 'react';
import type { Bucket, TodoItem } from '../ipc/contract';
import { BUCKET_LABEL, STATUS_LABEL, UI } from '../lib/labels';
import {
  AlarmClock,
  Check,
  FileText,
  Pin,
  PinOff,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import {
  formatDateTime,
  formatDue,
  formatOverdueCompact,
  fromLocalInput,
  isLongTitle,
  toIsoLocal,
  tomorrowMorning,
} from '../lib/format';
import { useCompletion } from '../skins/useCompletion';
import { usePmStore } from '../lib/pmMeta';
import { ConfirmPair } from './ConfirmPair';
import { PostponeMenu, type PostponePreset } from './PostponeMenu';

export interface TodoRowProps {
  item: TodoItem;
  selected?: boolean;
  nearest?: string;
  showBucketBadge?: boolean;
  onPin: (id: string, pinned: boolean) => void;
  onOpen: (id: string) => void;
  onComplete: (id: string) => void;
  onPostpone: (id: string, preset?: PostponePreset, until?: string) => void;
  onConfirmDone: (id: string) => void;
  onStillDoing: (id: string) => void;
  onTransferToFollowUp: (id: string, assignee: string, nextCheckAt?: string) => void;
  onDropTransfer: (id: string, assignee: string, reason?: string) => void;
  onRejectTransfer: (id: string) => void;
  onIsMine: (id: string) => void;
  onNotMine: (id: string) => void;
  onBriefHoldClick?: () => void;
}

const SHORT_BUCKET: Record<Bucket, string> = {
  mine: '待我',
  followUp: '跟进',
  confirm: '待确认',
  earlier: '较早',
  archived: '回看',
};

export function TodoRow({
  item,
  selected = false,
  nearest,
  showBucketBadge = false,
  onPin,
  onOpen,
  onComplete,
  onPostpone,
  onConfirmDone,
  onStillDoing,
  onTransferToFollowUp,
  onDropTransfer,
  onRejectTransfer,
  onIsMine,
  onNotMine,
  onBriefHoldClick,
}: TodoRowProps): React.ReactElement {
  const pm = usePmStore();
  const meta = pm.todos[item.id];
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const menu = React.useRef<HTMLDialogElement>(null);

  // 转派时内联快速选下次检查时间 / 退出原因
  const suggestedAssignee = meta?.handoff?.assignee || meta?.suggestedAssignee || '小王';
  const [transferStep, setTransferStep] = useState<null | 'follow' | 'drop'>(null);
  const [assigneeInput, setAssigneeInput] = useState(suggestedAssignee);
  const [checkInput, setCheckInput] = useState('');
  const [dropReason, setDropReason] = useState('');

  React.useLayoutEffect(() => {
    const node = menu.current;
    if (!node || !at) return;
    node.showModal();
    node.style.left = Math.max(8, Math.min(at.x + 2, window.innerWidth - node.offsetWidth - 8)) + 'px';
    // 顺移几像素展开，避免菜单上沿刚好切在当前行文字腰部露出半行残字
    node.style.top = Math.max(8, Math.min(at.y + 4, window.innerHeight - node.offsetHeight - 8)) + 'px';
    // popover-origin：菜单从鼠标点击的那一点长出来（向上翻时锚在菜单底边）
    const originX = Math.max(0, Math.min(node.offsetWidth, at.x - parseFloat(node.style.left)));
    const flipUp = at.y + node.offsetHeight + 8 > window.innerHeight;
    const originY = flipUp ? node.offsetHeight : 0;
    node.style.setProperty('--menu-origin', `${originX.toFixed(0)}px ${originY}px`);
    const close = () => setAt(null);
    window.addEventListener('blur', close);
    return () => {
      node.close();
      window.removeEventListener('blur', close);
    };
  }, [at]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [postponeAnchor, setPostponeAnchor] = useState<{ x: number; y: number } | null>(null);

  const dueText = formatDue(item.dueAtLocal, item.dueHasClock);
  const long = isLongTitle(item.title);
  const statusLabel = STATUS_LABEL[item.status];
  const isDone = item.status === 'done' || item.status === 'closed' || item.status === 'archived';
  const isFollow = item.bucket === 'followUp' || item.ownerKind === 'other';
  const overdueText = isDone ? '' : formatOverdueCompact(item.overdueMinutes);
  const dueMs = item.dueAtLocal ? Date.parse(item.dueAtLocal) : NaN;
  const dueDelta = Number.isFinite(dueMs) ? dueMs - Date.now() : Infinity;
  const urgentDue: 'overdue' | 'soon' | 'today' | undefined = isDone
    ? undefined
    : overdueText
      ? 'overdue'
      : (item.urgency === 'high' || dueDelta <= 2 * 3600 * 1000) && dueText
        ? 'soon'
        : dueDelta <= 24 * 3600 * 1000 && dueText
          ? 'today'
          : undefined;
  const accessibleTime = dueText || (item.origin === 'manual' ? '' : item.dueRaw || UI.timeUnknown);

  const gesture = useCompletion(isDone, () => onComplete(item.id), onBriefHoldClick, item.id);
  const checkLabel = isDone
    ? '重新打开'
    : isFollow
      ? gesture.method === 'hold'
        ? '长按确认收齐'
        : '确认收齐'
      : gesture.method === 'hold'
        ? '长按完成'
        : '标记完成';

  const ownerDisplay =
    meta?.handoff?.mode === 'dropped'
      ? `${meta.handoff.assignee}接手（已退出跟进）`
      : meta?.handoff?.mode === 'followUp'
        ? `等 ${meta.handoff.assignee} 交付`
        : item.ownerKind === 'unknown'
          ? '负责人待确认'
          : isFollow && item.ownerName
            ? `等 ${item.ownerName} 交付`
            : item.ownerName
              ? `${item.ownerName}负责`
              : item.origin === 'manual'
                ? '本机待办'
                : '';

  const contextParts = [
    item.conversationType === 'private' ? '私聊' : '',
    item.groupName || (item.origin === 'manual' ? '本机' : ''),
    meta?.versionTag ?? '',
    ownerDisplay,
  ].filter(Boolean);

  const remindIso = meta?.nextCheckAt || item.postponeUntil;
  const hasFutureRemind = !!remindIso && Date.parse(remindIso) > Date.now() && !isDone;
  const latestUrge = meta?.urgeLogs?.[0];

  const rowClass = [
    'wp-row',
    !isDone && (item.pinnedTop || item.id === nearest || meta?.blocking?.active) ? 'wp-priority' : '',
    selected ? 'wp-row--selected' : '',
    overdueText ? 'wp-row--overdue' : '',
    !isDone && item.urgency === 'high' ? 'wp-row--urgent' : '',
    meta?.blocking?.active && !isDone ? 'wp-row--blocking' : '',
    item.status === 'done' ? 'wp-row--done' : isDone ? 'wp-row--inactive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={`wp-row-slot ${gesture.collapsing ? 'wp-row-slot--collapsing' : ''}`}
      data-todo-id={item.id}
      role="listitem"
    >
      <div className="wp-row-slot-inner">
        <div
          className={rowClass}
          data-todo-id={item.id}
          data-completing={gesture.completing ? 'true' : undefined}
          onContextMenu={(e) => {
            e.preventDefault();
            if (!menuOpen) setAt({ x: e.clientX, y: e.clientY });
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || isDone || menuOpen) return;
            const target = e.target as HTMLElement;
            if (target.closest('input, textarea, select, dialog')) return;
            if (e.key === 'p' || e.key === 'P') {
              e.preventDefault();
              setMenuOpen(true);
            }
          }}
        >
          <button
            type="button"
            className={`wp-check ${item.status === 'done' ? 'wp-check--on' : isDone ? 'wp-check--reopen' : ''}`}
            {...gesture.check}
            aria-label={checkLabel}
            title={checkLabel}
            onClick={(e) => {
              e.stopPropagation();
              if (gesture.shouldIgnoreCheckClick(e)) return;
              if (isDone || gesture.method !== 'hold' || e.detail === 0) gesture.finish();
            }}
          >
            <span className="wp-check-box" aria-hidden="true">
              {isDone && item.status !== 'done' ? (
                <RotateCcw aria-hidden="true" size={14} />
              ) : (
                <Check aria-hidden="true" size={13} strokeWidth={3} />
              )}
            </span>
          </button>

          {at && (
            <dialog
              className="wp-row-menu"
              ref={menu}
              aria-label="待办操作"
              onCancel={(e) => {
                e.preventDefault();
                setAt(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setAt(null);
                }
                if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
                e.preventDefault();
                const buttons = [...e.currentTarget.querySelectorAll('button')];
                const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
                buttons[(i + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length]?.focus();
              }}
              onClick={(e) => {
                e.stopPropagation();
                setAt(null);
              }}
            >
              <button type="button" onClick={() => onOpen(item.id)}>
                <FileText aria-hidden="true" size={15} />
                查看详情
              </button>
              {!isDone && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    // 在鼠标右键原地展开推迟菜单，而不是跳到行尾闹钟按钮处
                    setPostponeAnchor({ x: at?.x ?? e.clientX, y: at?.y ?? e.clientY });
                    setAt(null);
                    setMenuOpen(true);
                  }}
                >
                  <AlarmClock aria-hidden="true" size={15} />
                  {isFollow ? '设置下次检查' : '推迟提醒'}
                </button>
              )}
              {!isDone && (
                <button type="button" onClick={() => onPin(item.id, !item.pinnedNote)}>
                  {item.pinnedNote ? (
                    <>
                      <PinOff aria-hidden="true" size={15} />
                      收回便签
                    </>
                  ) : (
                    <>
                      <Pin aria-hidden="true" size={15} />
                      钉成便签
                    </>
                  )}
                </button>
              )}
              <button type="button" onClick={() => gesture.finish()}>
                {isDone ? (
                  <>
                    <RotateCcw aria-hidden="true" size={15} />
                    重新打开
                  </>
                ) : (
                  <>
                    <Check aria-hidden="true" size={15} />
                    {isFollow ? '确认收齐' : '标记完成'}
                  </>
                )}
              </button>
            </dialog>
          )}

          <div className="wp-row-main">
            <button
              type="button"
              ref={gesture.title}
              {...gesture.swipe}
              onClick={(e) => {
                if (!gesture.suppress.current || !e.detail) onOpen(item.id);
                gesture.suppress.current = false;
              }}
              aria-label={[item.title, contextParts.join('，'), accessibleTime, isDone && statusLabel]
                .filter(Boolean)
                .join('，')}
              className="wp-row-title"
              lang="zh-CN"
              title={item.title}
              data-long={long ? 'true' : 'false'}
            >
              <span>{item.title}</span>
            </button>

            {/* 统一两行结构：群名 · 负责人（极简视图亦可见），只突出逾期/阻断/待核实/提醒 */}
            <div className="wp-row-context">
              {showBucketBadge && (
                <span className="wp-inline-state wp-inline-state--bucket" title={BUCKET_LABEL[item.bucket]}>
                  {SHORT_BUCKET[item.bucket]}
                </span>
              )}
              {contextParts.length > 0 && (
                <span className="wp-row-byline" title={contextParts.join(' · ')}>
                  {contextParts.join(' · ')}
                </span>
              )}
            </div>

            {(!isDone && (meta?.blocking?.active || item.status === 'suspectDone' || hasFutureRemind || latestUrge || (!item.modelConfirmed && item.origin !== 'manual' && item.origin !== 'rebuilt'))) ||
            (isDone && meta?.handoff?.mode === 'dropped') ? (
              <div className="wp-row-signals">
                {meta?.blocking?.active && !isDone && (
                  <span className="wp-signal wp-signal--danger">
                    <ShieldAlert aria-hidden="true" size={12} />
                    阻断：{meta.blocking.reason || '挡住下一步交付'}
                  </span>
                )}
                {item.status === 'suspectDone' && (
                  <span className="wp-signal wp-signal--warn">
                    {meta?.evidenceUncertain ? '有人说已发，客户版待核实' : '疑似已完成，待核实'}
                  </span>
                )}
                {hasFutureRemind && remindIso && (
                  <span className="wp-signal wp-signal--accent">
                    {isFollow ? '下次检查' : '提醒'} {formatDateTime(remindIso)}
                  </span>
                )}
                {latestUrge && !isDone && (
                  <span className="wp-signal wp-signal--muted" title={latestUrge.note}>
                    催办：{latestUrge.note}
                  </span>
                )}
                {!isDone && !item.modelConfirmed && item.origin !== 'manual' && item.origin !== 'rebuilt' && (
                  <span className="wp-signal wp-signal--muted">{UI.unconfirmed}</span>
                )}
                {isDone && meta?.handoff?.mode === 'dropped' && (
                  <span className="wp-signal wp-signal--muted">
                    {meta.handoff.reason || `${meta.handoff.assignee}接手，已退出跟进`}
                  </span>
                )}
              </div>
            ) : null}

            {/* 疑似完成（待核实） */}
            {item.status === 'suspectDone' ? (
              <div className="wp-row-actions">
                <ConfirmPair
                  primaryLabel={UI.confirmDone}
                  secondaryLabel="未确认，继续跟进"
                  onPrimary={() => onConfirmDone(item.id)}
                  onSecondary={() => onStillDoing(item.id)}
                  ariaLabel={`「${item.title}」交付待核实`}
                />
              </div>
            ) : null}

            {/* 疑似已转派：明确三选一（交给接手人继续跟进 / 还是我负责 / 不再跟进） */}
            {item.status === 'suspectTransferred' ? (
              <div className="wp-row-actions wp-transfer-box" onClick={(e) => e.stopPropagation()}>
                {transferStep === null && (
                  <div className="wp-transfer-choices" role="group" aria-label={`「${item.title}」转派处理`}>
                    <button
                      type="button"
                      className="wp-btn wp-btn--primary wp-btn--tiny"
                      onClick={() => {
                        setAssigneeInput(suggestedAssignee);
                        setTransferStep('follow');
                      }}
                    >
                      交给{suggestedAssignee}，继续跟进
                    </button>
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost wp-btn--tiny"
                      onClick={() => onRejectTransfer(item.id)}
                    >
                      还是我负责
                    </button>
                    <button
                      type="button"
                      className="wp-btn wp-btn--ghost wp-btn--tiny"
                      onClick={() => {
                        setAssigneeInput(suggestedAssignee);
                        setTransferStep('drop');
                      }}
                    >
                      我不再跟进
                    </button>
                  </div>
                )}

                {transferStep === 'follow' && (
                  <div className="wp-transfer-inline">
                    <div className="wp-transfer-inline-row">
                      <label className="wp-transfer-field">
                        <span>接手人</span>
                        <input
                          className="wp-input wp-input--tiny"
                          value={assigneeInput}
                          onChange={(e) => setAssigneeInput(e.target.value)}
                          placeholder="接手人姓名"
                        />
                      </label>
                      <label className="wp-transfer-field">
                        <span>下次检查（可选）</span>
                        <input
                          type="datetime-local"
                          className="wp-input wp-input--tiny"
                          value={checkInput}
                          onChange={(e) => setCheckInput(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="wp-transfer-inline-acts">
                      <button
                        type="button"
                        className="wp-text-act"
                        onClick={() => {
                          const d = tomorrowMorning(new Date());
                          d.setMinutes(30);
                          onTransferToFollowUp(item.id, assigneeInput, toIsoLocal(d));
                          setTransferStep(null);
                        }}
                      >
                        明早 09:30 查
                      </button>
                      <button
                        type="button"
                        className="wp-btn wp-btn--primary wp-btn--tiny"
                        onClick={() => {
                          const iso = checkInput ? fromLocalInput(checkInput) : undefined;
                          onTransferToFollowUp(item.id, assigneeInput, iso);
                          setTransferStep(null);
                        }}
                      >
                        确认转入「跟进」
                      </button>
                      <button
                        type="button"
                        className="wp-btn wp-btn--ghost wp-btn--tiny"
                        onClick={() => setTransferStep(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {transferStep === 'drop' && (
                  <div className="wp-transfer-inline">
                    <input
                      className="wp-input wp-input--tiny"
                      value={dropReason}
                      onChange={(e) => setDropReason(e.target.value)}
                      placeholder={`退出原因（默认：已转交${assigneeInput || '他人'}，不再跟进）`}
                      aria-label="退出跟进原因"
                    />
                    <div className="wp-transfer-inline-acts">
                      <button
                        type="button"
                        className="wp-btn wp-btn--primary wp-btn--tiny"
                        onClick={() => {
                          onDropTransfer(item.id, assigneeInput, dropReason);
                          setTransferStep(null);
                        }}
                      >
                        确认退出跟进
                      </button>
                      <button
                        type="button"
                        className="wp-btn wp-btn--ghost wp-btn--tiny"
                        onClick={() => setTransferStep(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            {/* 归属待确认 */}
            {!isDone &&
            item.status !== 'suspectDone' &&
            item.status !== 'suspectTransferred' &&
            (item.status === 'confirmPending' || item.ownerKind === 'unknown') ? (
              <div className="wp-row-actions">
                <ConfirmPair
                  primaryLabel={UI.isMine}
                  secondaryLabel={UI.notMine}
                  onPrimary={() => onIsMine(item.id)}
                  onSecondary={() => onNotMine(item.id)}
                  ariaLabel={`「${item.title}」归属待确认`}
                />
              </div>
            ) : null}
          </div>

          {(overdueText || dueText || (!isDone && (item.status === 'suspectDone' || item.status === 'confirmPending'))) && (
            <span className="wp-due" data-urgent-due={urgentDue} title={accessibleTime}>
              <span className="wp-due-text">{overdueText || (dueText ? dueText.replace('今天 ', '') : '')}</span>
              {!isDone && (item.status === 'suspectDone' || item.status === 'confirmPending') ? (
                <span className="wp-due-check">待确认</span>
              ) : null}
            </span>
          )}
          {!isDone ? (
            <div className="wp-row-side" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="wp-icon-btn"
                aria-label={item.pinnedNote ? '收回便签' : '钉成便签'}
                title={item.pinnedNote ? '收回便签' : '钉成便签'}
                onClick={() => onPin(item.id, !item.pinnedNote)}
              >
                {item.pinnedNote ? <PinOff aria-hidden="true" size={15} /> : <Pin aria-hidden="true" size={15} />}
              </button>
              <button
                type="button"
                className="wp-icon-btn"
                aria-label={isFollow ? '设置下次检查' : UI.postpone}
                title={isFollow ? '设置下次检查时间' : '推迟提醒'}
                aria-expanded={menuOpen}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setPostponeAnchor({ x: r.left, y: r.bottom });
                  setMenuOpen((v) => !v);
                }}
              >
                <AlarmClock aria-hidden="true" size={16} />
              </button>
              {menuOpen ? (
                <PostponeMenu
                  anchorPoint={postponeAnchor}
                  onPreset={(p) => {
                    setMenuOpen(false);
                    setPostponeAnchor(null);
                    onPostpone(item.id, p);
                  }}
                  onCustom={(until) => {
                    setMenuOpen(false);
                    setPostponeAnchor(null);
                    onPostpone(item.id, undefined, until);
                  }}
                  onClose={() => {
                    setMenuOpen(false);
                    setPostponeAnchor(null);
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
