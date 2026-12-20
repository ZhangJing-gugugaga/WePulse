/**
 * 完成 / 撤销轻量条：出现时不改变滚动位置与焦点。
 */

import React, { useEffect } from 'react';
import type { UndoEntry } from '../state/store';
import { UI } from '../lib/labels';

export interface UndoBarProps {
  undo: UndoEntry | null;
  onUndo: (id: string, action: UndoEntry['action']) => void;
  onDismiss: () => void;
}

/** 撤销条自动消失时间（毫秒） */
export const UNDO_TTL_MS = 8000;

export function UndoBar({ undo, onUndo, onDismiss }: UndoBarProps): React.ReactElement | null {
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(onDismiss, Math.max(0, undo.at + UNDO_TTL_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [undo, onDismiss]);

  if (!undo) return null;

  return (
    <div key={undo.at} className="wp-undo" role="status" aria-live="polite">
      <span className="wp-undo-text">{undo.action === 'undo' ? '已完成' : undo.transferred ? '已转派' : '已关闭'}「{undo.title}」</span>
      <button
        type="button"
        className="wp-btn wp-btn--ghost wp-btn--tiny"
        onClick={() => onUndo(undo.id, undo.action)}
      >
        {UI.undo}
      </button>
      <button
        type="button"
        className="wp-icon-btn wp-icon-btn--close"
        aria-label="关闭提示"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}
