/**
 * 临时通知卡态：高时效提醒到达时胶囊原地撑开，不抢焦点。
 *
 * 三个按钮：完成 / 稍后 / 忽略。数秒无操作自动缩回。
 */

import React, { useEffect } from 'react';
import { UI } from '../lib/labels';
import { formatDue } from '../lib/format';
import { StatusLamp } from '../components/StatusLamp';

export interface ToastCardProps {
  todoId: string;
  title: string;
  dueText?: string;
  onDone: (id: string) => void;
  onLater: (id: string) => void;
  onIgnore: (id: string) => void;
  onDismiss: () => void;
}

/** 无操作自动缩回时间（毫秒） */
export const TOAST_TTL_MS = 9000;

export function ToastCard({
  todoId,
  title,
  dueText,
  onDone,
  onLater,
  onIgnore,
  onDismiss,
}: ToastCardProps): React.ReactElement {
  useEffect(() => {
    const timer = setTimeout(onDismiss, TOAST_TTL_MS);
    return () => clearTimeout(timer);
  }, [onDismiss, todoId]);

  const due = dueText ? formatDue(dueText, true) : '';

  return (
    <div className="wp-toast" role="alertdialog" aria-label={`${UI.appName} 提醒`}>
      <div className="wp-toast-head">
        <StatusLamp tone="warn" text="高时效待办" />
        {due ? <span className="wp-toast-due">{due}</span> : null}
      </div>
      <div className="wp-toast-title" title={title}>
        {title}
      </div>
      <div className="wp-toast-actions">
        <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => onDone(todoId)}>
          {UI.done}
        </button>
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => onLater(todoId)}>
          1 小时后提醒
        </button>
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => onIgnore(todoId)}>
          忽略本次
        </button>
      </div>
    </div>
  );
}
