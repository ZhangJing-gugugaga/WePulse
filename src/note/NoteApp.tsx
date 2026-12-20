import '../styles/note.css';
/**
 * 单条 Pin 便签窗口。
 *
 * - 显示一条待办的标题与时效；
 * - 与清单同步更新（订阅 todos-changed）；
 * - 有明确关闭入口；
 * - 不因失焦收起（宿主窗口为 No-Activate + 工具窗口）。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Pin, PinOff, RotateCcw } from 'lucide-react';
import '../styles/deskExtras.css';
import type { AppError, TodoDetail } from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { toAppError, UI } from '../lib/labels';
import { formatDateTime, formatDue, formatOverdue } from '../lib/format';

export interface NoteAppProps {
  todoId: string;
}

export function NoteApp({ todoId }: NoteAppProps): React.ReactElement {
  const [detail, setDetail] = useState<TodoDetail | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  const load = useCallback(async () => {
    if (!todoId) {
      setError(toAppError(new Error('缺少待办编号')));
      return;
    }
    try {
      const res = await invokeCmd('todo_get', { id: todoId });
      setDetail(res);
      setError(null);
    } catch (e) {
      setError(toAppError(e));
    }
  }, [todoId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const off = listenEvent(EVT.todosChanged, () => {
      void load();
    });
    return off;
  }, [load]);

  const close = async (): Promise<void> => {
    try {
      await invokeCmd('note_close', { todoId });
      return;
    } catch {
      /* 关闭失败时仍尝试关窗，由宿主兜底 */
    }
    try {
      const mod = await import('@tauri-apps/api/window');
      await mod.getCurrentWindow().close();
    } catch {
      /* 浏览器/mock 环境无宿主窗口 */
      window.close();
    }
  };

  const complete = async (): Promise<void> => {
    if (!detail) return;
    try {
      const res = detail.canUndo
        ? await invokeCmd('todo_undo', {id:detail.id})
        : detail.canReopen ? await invokeCmd('todo_reopen', {id:detail.id})
        : await invokeCmd('todo_complete', { id: detail.id, mode: 'user' });
      setDetail(res);
    } catch (e) {
      setError(toAppError(e));
    }
  };

  if (error) {
    return (
      <div className="wp-note wp-glass-note wp-note--error">
        <div className="wp-note-title">{error.userMessage}</div>
        <div className="wp-note-sub">{error.nextAction}</div>
        <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => void load()}>重试</button>
        <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void close()}>
          关闭
        </button>
      </div>
    );
  }

  if (!detail) {
    return <div className="wp-note wp-glass-note">正在打开…</div>;
  }

  const dueText = formatDue(detail.dueAtLocal, detail.dueHasClock);
  const isDone = detail.status === 'done' || detail.status === 'closed' || detail.status === 'archived';

  const overdueText = isDone ? '' : formatOverdue(detail.overdueMinutes);
  return (
    <div className="wp-note wp-glass-note" data-tauri-drag-region>
      <div className="wp-note-head" data-tauri-drag-region>
        <span className="wp-note-group" data-tauri-drag-region><Pin aria-hidden="true" size={13}/>{detail.groupName ?? '手工待办'}</span>
        <button
          type="button"
          className="wp-icon-btn wp-icon-btn--close"
          aria-label="取消置顶并关闭便签"
          title="取消置顶并关闭便签"
          onClick={() => void close()}
        >
          <PinOff aria-hidden="true" size={15}/>
        </button>
      </div>
      <div className={`wp-note-title ${isDone ? 'wp-note-title--done' : ''}`} title={detail.title}>
        {detail.title}
      </div>
      <div className="wp-note-meta">
        {!isDone && !dueText && detail.origin === 'manual' && <span className="wp-tag wp-tag--muted">未设截止时间</span>}
        {!isDone && detail.postponeUntil && Date.parse(detail.postponeUntil) > Date.now() &&
          <span className="wp-tag wp-tag--time">提醒 {formatDateTime(detail.postponeUntil)}</span>}
        {overdueText ? <span className="wp-tag wp-tag--danger">{overdueText}</span> : null}
        {!overdueText && dueText ? <span className="wp-tag wp-tag--time">{dueText}</span> : null}
        {!overdueText && !dueText && detail.origin !== 'manual' ? <span className="wp-tag wp-tag--muted">{detail.dueRaw ?? UI.timeUnknown}</span> : null}
      </div>
      {detail.actionText && detail.actionText !== detail.title && (
        <div className="wp-note-sub selectable" title={detail.actionText}>{detail.actionText}</div>
      )}
      <div className="wp-note-actions">
        {!isDone ? (
          <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => void complete()}>
            <Check aria-hidden="true" size={14}/>{UI.done}
          </button>
        ) : (
          <><span className="wp-tag wp-tag--muted">{detail.status === 'done' ? '已完成' : detail.status === 'archived' ? '回看' : '已关闭'}</span>
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void complete()}><RotateCcw aria-hidden="true" size={14}/>{detail.canUndo ? '撤销完成' : '重新打开'}</button></>
        )}
      </div>
    </div>
  );
}
