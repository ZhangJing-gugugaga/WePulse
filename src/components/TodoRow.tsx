/**
 * 单行待办：标题（长标题单行省略 + tooltip）、时效文字、行内双按钮、完成勾选。
 */

import React, { useState } from 'react';
import type { TodoItem } from '../ipc/contract';
import { ORIGIN_LABEL, STATUS_LABEL, UI } from '../lib/labels';
import { AlarmClock, Check } from 'lucide-react';
import { formatDateTime, formatDue, formatOverdue, isLongTitle } from '../lib/format';
import { ConfirmPair } from './ConfirmPair';
import { PostponeMenu, type PostponePreset } from './PostponeMenu';

export interface TodoRowProps {
  item: TodoItem;
  selected?: boolean;
  onOpen: (id: string) => void;
  onComplete: (id: string) => void;
  onPostpone: (id: string, preset?: PostponePreset, until?: string) => void;
  onConfirmDone: (id: string) => void;
  onStillDoing: (id: string) => void;
  onAcceptTransfer: (id: string) => void;
  onRejectTransfer: (id: string) => void;
  onIsMine: (id: string) => void;
  onNotMine: (id: string) => void;
}

export function TodoRow({
  item,
  selected = false,
  onOpen,
  onComplete,
  onPostpone,
  onConfirmDone,
  onStillDoing,
  onAcceptTransfer,
  onRejectTransfer,
  onIsMine,
  onNotMine,
}: TodoRowProps): React.ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);

  const dueText = formatDue(item.dueAtLocal, item.dueHasClock);
  const long = isLongTitle(item.title);
  const statusLabel = STATUS_LABEL[item.status];
  const originLabel = ORIGIN_LABEL[item.origin];
  const isDone = item.status === 'done' || item.status === 'closed' || item.status === 'archived';
  const overdueText = isDone ? '' : formatOverdue(item.overdueMinutes);
  const accessibleTime = dueText || (item.origin === 'manual' ? '' : item.dueRaw || UI.timeUnknown);

  const rowClass = [
    'wp-row',
    selected ? 'wp-row--selected' : '',
    overdueText ? 'wp-row--overdue' : '',
    !isDone && item.urgency === 'high' ? 'wp-row--urgent' : '',
    isDone ? 'wp-row--done' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rowClass}
      data-todo-id={item.id}
      onClick={() => onOpen(item.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(item.id);
        }
      }}
      aria-label={[item.title, accessibleTime, isDone && statusLabel].filter(Boolean).join('，')}
    >
      <button
        type="button"
        className={`wp-check ${isDone ? 'wp-check--on' : ''}`}
        aria-label={isDone ? '取消完成' : '标记完成'}
        title={isDone ? '取消完成' : '标记完成'}
        onClick={(e) => {
          e.stopPropagation();
          onComplete(item.id);
        }}
      >
        <span className="wp-check-box" aria-hidden="true">
          <Check size={13} strokeWidth={3} />
        </span>
      </button>

      <div className="wp-row-main">
        <div
          className="wp-row-title"
          title={item.title}
          data-long={long ? 'true' : 'false'}
        >
          {item.title}
        </div>

        <div className="wp-row-meta">
          {overdueText ? <span className="wp-tag wp-tag--danger">{overdueText}</span> : null}
          {!overdueText && dueText ? <span className="wp-tag wp-tag--time">{dueText}</span> : null}
          {!overdueText && !dueText && item.origin !== 'manual' ? (
            <span className="wp-tag wp-tag--muted">{item.dueRaw ?? UI.timeUnknown}</span>
          ) : null}
          {originLabel && item.origin !== 'manual' ? <span className="wp-tag wp-tag--origin">{originLabel}</span> : null}
          {statusLabel && item.status !== 'open' ? (
            <span className="wp-tag wp-tag--status">{statusLabel}</span>
          ) : null}
          {item.postponeUntil && Date.parse(item.postponeUntil) > Date.now() && !isDone ? <span className="wp-tag wp-tag--time">提醒 {formatDateTime(item.postponeUntil)}</span> : null}
          {!item.modelConfirmed && item.origin !== 'manual' && item.origin !== 'rebuilt' ? (
            <span className="wp-tag wp-tag--muted" title="由本地规则生成，未经识别服务确认">
              {UI.unconfirmed}
            </span>
          ) : null}
          {item.groupName ? <span className="wp-row-group" title={item.groupName}>{item.groupName}</span> : null}
          {item.ownerName && item.ownerKind === 'other' ? (
            <span className="wp-row-group">{item.ownerName}</span>
          ) : null}
        </div>

        {/* 行内显式双按钮 */}
        {item.status === 'suspectDone' ? (
          <div className="wp-row-actions">
            <ConfirmPair
              primaryLabel={UI.confirmDone}
              secondaryLabel={UI.stillDoing}
              onPrimary={() => onConfirmDone(item.id)}
              onSecondary={() => onStillDoing(item.id)}
              ariaLabel={`「${item.title}」疑似已完成`}
            />
          </div>
        ) : null}

        {item.status === 'suspectTransferred' ? (
          <div className="wp-row-actions">
            <ConfirmPair
              primaryLabel={UI.confirmTransferOut}
              secondaryLabel={UI.stillMine}
              onPrimary={() => onAcceptTransfer(item.id)}
              onSecondary={() => onRejectTransfer(item.id)}
              ariaLabel={`「${item.title}」疑似已转派`}
            />
          </div>
        ) : null}

        {!isDone && (item.status === 'confirmPending' || item.ownerKind === 'unknown') ? (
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

      {!isDone ? (
        <div className="wp-row-side" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="wp-icon-btn"
            aria-label={UI.postpone}
            title="推迟提醒" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <AlarmClock size={16} />
          </button>
          {menuOpen ? (
            <PostponeMenu
              onPreset={(p) => {
                setMenuOpen(false);
                onPostpone(item.id, p);
              }}
              onCustom={(until) => {
                setMenuOpen(false);
                onPostpone(item.id, undefined, until);
              }}
              onClose={() => setMenuOpen(false)}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
