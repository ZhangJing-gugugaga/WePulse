/**
 * 轻胶囊态：左侧状态灯 + 右侧单一主信息。
 *
 * - 悬停时可用左右小箭头或滚轮切换预览（预览只影响胶囊文本，不改清单）。
 * - 鼠标移开后若为 0 条待办则自动缩回细条（由 IslandShell 决定）。
 */

import React, { useEffect, useState } from 'react';
import type { TodoItem, TopPriority } from '../ipc/contract';
import { UI } from '../lib/labels';
import { formatDue } from '../lib/format';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { StatusLamp } from '../components/StatusLamp';

export interface CapsuleProps {
  top: TopPriority;
  /** 可预览的待办（最多取前 5 条） */
  preview: TodoItem[];
  anchor: 'top' | 'left' | 'right' | 'bottom';
  onClick: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onDragStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** 引导未完成时的可跳过入口（点击打开设置窗口，不触发胶囊展开） */
  onboardEntry?: { text: string; onClick: () => void };
}

export function Capsule({
  top,
  preview,
  anchor,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onDragStart,
  onboardEntry,
}: CapsuleProps): React.ReactElement {
  const [index, setIndex] = useState(0);
  const [previewing, setPreviewing] = useState(false);

  const [inside, setInside] = useState(false);
  useEffect(() => {
    if (!inside) return;
    const timer = window.setTimeout(() => setPreviewing(true), 200);
    return () => window.clearTimeout(timer);
  }, [inside]);

  // 列表更新时保持鼠标的当前预览意图。
  useEffect(() => {
    setIndex(0);
  }, [preview.length, top.text]);

  const current = preview[index];
  const showPreview = previewing && current !== undefined;

  const due = showPreview ? formatDue(current.dueAtLocal, current.dueHasClock) : '';
  const text = showPreview ? [current.title, due].filter(Boolean).join(' · ') : top.text;
  const tone = showPreview ? (current.overdueMinutes ? 'danger' : current.urgency === 'high' ? 'warn' : 'neutral') : top.tone;

  const step = (delta: number): void => {
    if (preview.length === 0) return;
    if (!previewing) { setIndex(delta > 0 ? 0 : preview.length - 1); setPreviewing(true); return; }
    setIndex((prev) => {
      const next = prev + delta;
      if (next < 0) return preview.length - 1;
      if (next >= preview.length) return 0;
      return next;
    });
  };

  return (
    <div
      className={`wp-capsule wp-capsule--${anchor} wp-capsule--${tone}`}
      role="button"
      tabIndex={0}
      aria-label={`${UI.appName}：${text}。点击展开清单`}
      onClick={onClick}
      onPointerEnter={() => { setInside(true); onPointerEnter(); }}
      onPointerLeave={() => {
        setInside(false);
        setIndex(0);
        setPreviewing(false);
        onPointerLeave();
      }}
      onPointerDown={onDragStart}
      onPointerCancel={() => { setInside(false); setPreviewing(false); }}
      onWheel={(e) => {
        if (e.deltaY) step(e.deltaY > 0 ? 1 : -1);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          step(1);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          step(-1);
        }
      }}
    >
      <StatusLamp tone={tone} pulsing={top.kind === 'reading'} />
      <span key={text} className="wp-capsule-text">
        <span>{showPreview ? current.title : text}</span>
        {showPreview && <small>{due && `${due} · `}{index + 1} / {preview.length}</small>}
      </span>
      {onboardEntry && !preview.length ? (
        <button
          type="button"
          className="wp-capsule-entry"
          onClick={(e) => {
            e.stopPropagation();
            onboardEntry.onClick();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {onboardEntry.text}
        </button>
      ) : null}
      {preview.length > 1 && showPreview ? (
        <span className="wp-capsule-arrows" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="wp-icon-btn wp-icon-btn--tiny"
            aria-label="上一条"
            onClick={() => step(-1)}
          >
            <ChevronLeft size={15}/>
          </button>
          <button
            type="button"
            className="wp-icon-btn wp-icon-btn--tiny"
            aria-label="下一条"
            onClick={() => step(1)}
          >
            <ChevronRight size={15}/>
          </button>
        </span>
      ) : null}
    </div>
  );
}
