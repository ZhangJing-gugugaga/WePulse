/**
 * 临时通知卡：高时效/短时/跟进提醒到达时展示，明确列出提醒对象、群名与事项内容。
 */

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { UI } from '../lib/labels';
import { formatDue } from '../lib/format';
import { StatusLamp } from '../components/StatusLamp';

export interface ToastCardProps {
  todoId: string;
  title: string;
  groupName?: string;
  ownerName?: string;
  targetSummary?: string;
  dueText?: string;
  onDone: (id: string) => Promise<boolean>;
  onLater: (id: string) => Promise<boolean>;
  onIgnore: (id: string) => void;
  onOpen: () => void;
  onDismiss: () => void;
}

export { TOAST_TTL_MS } from './dwell';

export function ToastCard({
  todoId,
  title,
  groupName,
  ownerName,
  targetSummary,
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

  useEffect(() => {
    if (result === 'saved') {
      onDismiss();
    }
  }, [onDismiss, todoId, result]);

  const due = dueText ? formatDue(dueText, true) : '';
  const headText =
    result === 'failed'
      ? '未确认保存，请重试'
      : saving
        ? '正在保存…'
        : targetSummary || '高时效提醒';
  const contextMeta = [groupName, ownerName ? `对象：${ownerName}` : ''].filter(Boolean).join(' · ');

  return (
    <div className="wp-toast" role="alertdialog" aria-label={`${UI.appName} 提醒`}>
      <header className="wp-toast-head">
        {result === 'failed' ? (
          <span role="alert">
            <StatusLamp tone="danger" text={headText} />
          </span>
        ) : (
          <StatusLamp tone="warn" text={headText} />
        )}
        {due ? <span className="wp-toast-due">{due}</span> : null}
        <button
          type="button"
          className="wp-icon-btn wp-icon-btn--tiny wp-icon-btn--close"
          aria-label="关闭提醒"
          onClick={(e) => {
            e.stopPropagation();
            onDismiss();
          }}
        >
          <X aria-hidden="true" size={14} />
        </button>
      </header>
      <button type="button" className="wp-toast-title" onClick={onOpen} title={title}>
        {title}
      </button>
      {contextMeta && <div className="wp-toast-meta">{contextMeta}</div>}
      <div className="wp-toast-actions">
        <button
          type="button"
          className="wp-btn wp-btn--primary wp-btn--tiny"
          disabled={saving}
          onClick={() => void save(onDone)}
        >
          {UI.done}
        </button>
        <button
          type="button"
          className="wp-btn wp-btn--ghost wp-btn--tiny"
          disabled={saving}
          onClick={() => void save(onLater)}
        >
          1小时后
        </button>
        <button
          type="button"
          className="wp-btn wp-btn--ghost wp-btn--tiny"
          disabled={saving}
          onClick={() => onIgnore(todoId)}
        >
          忽略
        </button>
      </div>
    </div>
  );
}
