/**
 * 临时通知卡态：高时效提醒到达时胶囊原地撑开，不抢焦点。
 *
 * 三个按钮：完成 / 稍后 / 忽略。停留时间由 IslandShell 管理。
 */

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { UI } from '../lib/labels';
import { formatDue } from '../lib/format';
import { StatusLamp } from '../components/StatusLamp';

export interface ToastCardProps {
  todoId: string;
  title: string;
  dueText?: string;
  onDone: (id: string) => Promise<boolean>;
  onLater: (id: string) => Promise<boolean>;
  onIgnore: (id: string) => void;
  onOpen: () => void;
  onDismiss: () => void;
}

/** 无操作自动缩回时间（毫秒） */
export { TOAST_TTL_MS } from './dwell';

export function ToastCard({
  todoId,
  title,
  dueText,
  onDone,
  onLater,
  onIgnore,
  onOpen,
  onDismiss,
}: ToastCardProps): React.ReactElement {
  const [result, setResult] = useState<'idle' | 'saving' | 'failed' | 'saved'>('idle');
  const saving = result === 'saving' || result === 'saved';
  const save = async (action: ToastCardProps['onDone']) => {
    if (saving) return;
    setResult('saving');
    const ok = await action(todoId).catch(() => false);
    setResult(ok ? 'saved' : 'failed');
  };

  // 已被新卡或清单替换时，旧请求的结果不能再收起当前窗口。
  useEffect(() => {
    if (result === 'saved') { onDismiss(); return; }
  }, [onDismiss, todoId, result]);

  const due = dueText ? formatDue(dueText, true) : '';

  return (
    <div className="wp-toast" role="alertdialog" aria-label={`${UI.appName} 提醒`}>
      <header className="wp-toast-head">
        {result === 'failed'
          ? <span role="alert"><StatusLamp tone="danger" text="未确认保存，请重试" /></span>
          : <StatusLamp tone="warn" text={saving ? '正在保存…' : '高时效待办'} />}
        {due ? <span className="wp-toast-due">{due}</span> : null}
        <button type="button" className="wp-icon-btn wp-icon-btn--tiny wp-icon-btn--close" aria-label="关闭提醒" onClick={e => { e.stopPropagation(); onDismiss(); }}><X aria-hidden="true" size={14} /></button>
      </header>
      <button type="button" className="wp-toast-title" onClick={onOpen} title={title}>
        {title}
      </button>
      <div className="wp-toast-actions">
        <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" disabled={saving} onClick={() => void save(onDone)}>
          {UI.done}
        </button>
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving} onClick={() => void save(onLater)}>
          1小时后
        </button>
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving} onClick={() => onIgnore(todoId)}>
          忽略
        </button>
      </div>
    </div>
  );
}
