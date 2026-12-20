/**
 * 单行待办：标题（长标题单行省略 + tooltip）、时效文字、行内双按钮、完成勾选。
 */

import React, { useState } from 'react';
import type { TodoItem } from '../ipc/contract';
import { ORIGIN_LABEL, STATUS_LABEL, UI } from '../lib/labels';
import { AlarmClock, Check, FileText, Pin, PinOff, RotateCcw } from 'lucide-react';
import { formatDateTime, formatDue, formatOverdueCompact, isLongTitle } from '../lib/format';
import { ConfirmPair } from './ConfirmPair';
import { PostponeMenu, type PostponePreset } from './PostponeMenu';

export interface TodoRowProps {
  item: TodoItem;
  selected?: boolean;
  onPin: (id: string, pinned: boolean) => void;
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
  onPin,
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
  const [at, setAt] = useState<{x:number; y:number} | null>(null);
  const menu = React.useRef<HTMLDialogElement>(null);
  React.useLayoutEffect(() => {
    const node = menu.current;
    if (!node || !at) return;
    node.showModal();
    node.style.left = Math.max(8, Math.min(at.x, window.innerWidth - node.offsetWidth - 8)) + 'px';
    node.style.top = Math.max(8, Math.min(at.y, window.innerHeight - node.offsetHeight - 8)) + 'px';
    const close = () => setAt(null);
    window.addEventListener('blur', close);
    return () => { node.close(); window.removeEventListener('blur', close); };
  }, [at]);

  const [menuOpen, setMenuOpen] = useState(false);

  const dueText = formatDue(item.dueAtLocal, item.dueHasClock);
  const long = isLongTitle(item.title);
  const statusLabel = STATUS_LABEL[item.status];
  const originLabel = ORIGIN_LABEL[item.origin];
  const isDone = item.status === 'done' || item.status === 'closed' || item.status === 'archived';
  const overdueText = isDone ? '' : formatOverdueCompact(item.overdueMinutes);
  const accessibleTime = dueText || (item.origin === 'manual' ? '' : item.dueRaw || UI.timeUnknown);

  const rowClass = [
    'wp-row',

    selected ? 'wp-row--selected' : '',
    overdueText ? 'wp-row--overdue' : '',
    !isDone && item.urgency === 'high' ? 'wp-row--urgent' : '',
    item.status === 'done' ? 'wp-row--done' : isDone ? 'wp-row--inactive' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rowClass}
      data-todo-id={item.id}
      onContextMenu={e => {
        e.preventDefault();
        if (!menuOpen) setAt({x:e.clientX,y:e.clientY});
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || isDone || menuOpen) return;
        const target = e.target as HTMLElement;
        if (target.closest('input, textarea, select, dialog')) return;
        if (e.key === 'p' || e.key === 'P') {
          e.preventDefault();
          setMenuOpen(true);
        }
      }}
      role="listitem"
    >
      <button
        type="button"
        className={`wp-check ${item.status === 'done' ? 'wp-check--on' : isDone ? 'wp-check--reopen' : ''}`}
        aria-label={isDone ? '重新打开' : '标记完成'}
        title={isDone ? '重新打开' : '标记完成'}
        onClick={(e) => {
          e.stopPropagation();
          onComplete(item.id);
        }}
      >
        <span className="wp-check-box" aria-hidden="true">
          {isDone && item.status !== 'done' ? <RotateCcw aria-hidden="true" size={14}/> : <Check aria-hidden="true" size={13} strokeWidth={3} />}
        </span>
      </button>

      {at && <dialog className="wp-row-menu" ref={menu} aria-label="待办操作"
        onCancel={e=>{ e.preventDefault(); setAt(null); }}
        onKeyDown={e=>{
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAt(null); }
          if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          const buttons = [...e.currentTarget.querySelectorAll('button')];
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(i + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length]?.focus();
        }}
        onClick={e=>{e.stopPropagation();setAt(null);}}>
        <button type="button" onClick={() => onOpen(item.id)}><FileText aria-hidden="true" size={15}/>查看详情</button>
        {!isDone && <button type="button" onClick={()=>setMenuOpen(true)}><AlarmClock aria-hidden="true" size={15}/>推迟提醒</button>}
        {!isDone && <button type="button" onClick={()=>onPin(item.id,!item.pinnedNote)}>
          {item.pinnedNote ? <><PinOff aria-hidden="true" size={15}/>收回便签</> : <><Pin aria-hidden="true" size={15}/>钉成便签</>}
        </button>}
        <button type="button" onClick={()=>onComplete(item.id)}>
          {isDone ? <><RotateCcw aria-hidden="true" size={15}/>重新打开</> : <><Check aria-hidden="true" size={15}/>标记完成</>}
        </button>
      </dialog>}
      <div className="wp-row-main">
        <button type="button" onClick={() => onOpen(item.id)}
          aria-label={[item.title, accessibleTime, isDone && statusLabel].filter(Boolean).join('，')}
          className="wp-row-title" lang="zh-CN"
          title={item.title}
          data-long={long ? 'true' : 'false'}
        >
          {item.title}
        </button>

        <div className="wp-row-meta">
          {item.conversationType === 'private' && <span className="wp-kind">私</span>}
          {item.origin === 'myPromise' && <span className="wp-row-group">· {originLabel}</span>}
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

        {!isDone && item.status !== 'suspectDone' && item.status !== 'suspectTransferred' && (item.status === 'confirmPending' || item.ownerKind === 'unknown') ? (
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

      {(overdueText || dueText) && <span className="wp-due" title={accessibleTime}>
        {overdueText ? overdueText
          : dueText.replace('今天 ', '')}
      </span>}
      {!isDone ? (
        <div className="wp-row-side" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="wp-icon-btn" aria-label={item.pinnedNote ? "收回便签" : "钉成便签"} title={item.pinnedNote ? '收回便签' : '钉成便签'}
            onClick={() => onPin(item.id, !item.pinnedNote)}>
            {item.pinnedNote ? <PinOff aria-hidden="true" size={15}/> : <Pin aria-hidden="true" size={15}/>}
          </button>
          <button
            type="button"
            className="wp-icon-btn"
            aria-label={UI.postpone}
            title="推迟提醒" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <AlarmClock aria-hidden="true" size={16} />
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
