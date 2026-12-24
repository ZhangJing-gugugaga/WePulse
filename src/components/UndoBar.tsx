/**
 * 完成 / 撤销轻量条：出现时不改变滚动位置与焦点。
 */

import React, { useEffect } from 'react';
import type { UndoEntry } from '../state/store';
import { UI } from '../lib/labels';

export interface UndoBarProps {
  undo: UndoEntry | null;
  stackCount?: number;
  onUndo: (id: string, action: UndoEntry['action']) => void;
  onDismiss: () => void;
}

export const UNDO_TTL_MS = 6000;

export function UndoBar({ undo, stackCount = 1, onUndo, onDismiss }: UndoBarProps): React.ReactElement | null {
  const node = React.useRef<HTMLDivElement>(null);
  const dismiss = React.useRef(onDismiss);
  const [paused, setPaused] = React.useState(false);
  dismiss.current = onDismiss;

  useEffect(() => {
    const bar = node.current;
    setPaused(false);
    if (!undo || !bar) return;
    let left = UNDO_TTL_MS;
    let start = 0;
    let timer: number | undefined;
    const pause = () => {
      setPaused(true);
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      left -= performance.now() - start;
    };
    const resume = () => {
      if (timer !== undefined || bar.matches(':hover,:focus-within')) return;
      setPaused(false);
      start = performance.now();
      timer = window.setTimeout(() => dismiss.current(), Math.max(0, left));
    };
    resume();
    bar.addEventListener('pointerenter', pause);
    bar.addEventListener('pointerleave', resume);
    bar.addEventListener('focusin', pause);
    bar.addEventListener('focusout', resume);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      bar.removeEventListener('pointerenter', pause);
      bar.removeEventListener('pointerleave', resume);
      bar.removeEventListener('focusin', pause);
      bar.removeEventListener('focusout', resume);
    };
  }, [undo]);

  if (!undo) return null;

  const prefix =
    undo.label ??
    (undo.action === 'undo' ? '已完成' : undo.transferred ? '已转派' : '已关闭');

  return (
    <div ref={node} key={undo.at} className="wp-undo" role="status" aria-live="polite">
      <span className="wp-undo-text">
        {prefix}：{undo.title}
      </span>
      {stackCount > 1 && (
        <span className="wp-undo-stack" aria-label={`共有 ${stackCount} 条可撤销`}>
          +{stackCount - 1}
        </span>
      )}
      <button
        type="button"
        className="wp-btn wp-btn--ghost wp-btn--tiny wp-undo-btn"
        onClick={() => onUndo(undo.id, undo.action)}
      >
        {UI.undo}
        <kbd className="wp-kbd" aria-hidden="true">Ctrl+Z</kbd>
      </button>
      <button
        type="button"
        className="wp-icon-btn wp-icon-btn--close"
        aria-label="关闭提示"
        onClick={onDismiss}
      >
        ×
      </button>
      <span className="wp-undo-track" aria-hidden="true">
        <span
          className="wp-undo-fill"
          style={{ animationDuration: `${UNDO_TTL_MS}ms`, animationPlayState: paused ? 'paused' : 'running' }}
        />
      </span>
    </div>
  );
}
