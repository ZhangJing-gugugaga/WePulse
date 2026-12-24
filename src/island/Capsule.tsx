/**
 * 轻胶囊态：左侧状态灯 + 右侧单一主信息。
 *
 * 确定性点击规则：
 * - 主体单击始终打开待办清单（若当前主状态为「已过期」，直达全量已过期聚合视图）。
 * - 悬停展示临时预览与左右切换，同时提供独立「查看详情」按钮打开当前预览项，
 *   绝不在悬停 200ms 后悄悄偷换主体点击目标，保证手快手慢结果一致。
 */

import React, { useEffect, useRef, useState } from 'react';
import type { TodoItem, TopPriority } from '../ipc/contract';
import type { TriageLens } from './focusBridge';
import { UI } from '../lib/labels';
import { formatDue } from '../lib/format';
import { ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { StatusLamp } from '../components/StatusLamp';
import { useAppearance } from '../skins/appearance';
import { getLook } from '../skins/model';
import { playRimOrbit } from '../skins/glassOptics';

export interface CapsuleProps {
  top: TopPriority;
  preview: TodoItem[];
  anchor: 'top' | 'left' | 'right' | 'bottom';
  onClick: (todoId?: string, lens?: TriageLens) => void;
  onInteract: () => void;
  onDragStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
}

export function Capsule({
  top,
  preview,
  anchor,
  onClick,
  onInteract,
  onDragStart,
}: CapsuleProps): React.ReactElement {
  const [index, setIndex] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const prefs = useAppearance();
  const capRef = useRef<HTMLDivElement>(null);
  const rimRef = useRef<HTMLCanvasElement>(null);
  const glassLight = prefs.skin === 'glass' && getLook(prefs, 'island').ornament !== false;

  useEffect(() => {
    if (!glassLight) return;
    return playRimOrbit(capRef.current, rimRef.current, true);
  }, [glassLight, top.text]);

  const [inside, setInside] = useState(false);
  useEffect(() => {
    if (!inside) return;
    const timer = window.setTimeout(() => setPreviewing(true), 220);
    return () => window.clearTimeout(timer);
  }, [inside]);

  useEffect(() => {
    setIndex(0);
  }, [preview.length, top.text]);

  const current = preview[index];
  const showPreview = previewing && current !== undefined;

  const due = showPreview ? formatDue(current.dueAtLocal, current.dueHasClock) : '';
  const text = showPreview ? [current.title, due].filter(Boolean).join(' · ') : top.text;
  const tone = showPreview
    ? current.overdueMinutes
      ? 'danger'
      : current.urgency === 'high'
        ? 'warn'
        : 'neutral'
    : top.tone;

  const step = (delta: number): void => {
    onInteract();
    if (preview.length === 0) return;
    if (!previewing) {
      setIndex(delta > 0 ? 0 : preview.length - 1);
      setPreviewing(true);
      return;
    }
    setIndex((prev) => {
      const next = prev + delta;
      if (next < 0) return preview.length - 1;
      if (next >= preview.length) return 0;
      return next;
    });
  };

  // 主体单击永远打开清单；已过期状态直达全量已过期视图
  const openList = (): void => {
    onClick(undefined, top.kind === 'overdue' ? 'overdue' : undefined);
  };

  return (
    <div
      ref={capRef}
      className={`wp-capsule wp-capsule--${anchor} wp-capsule--${tone}`}
      onPointerEnter={() => {
        setInside(true);
      }}
      onPointerLeave={() => {
        setInside(false);
        setIndex(0);
        setPreviewing(false);
      }}
      onPointerDown={onDragStart}
      onPointerCancel={() => {
        setInside(false);
        setPreviewing(false);
      }}
      onWheel={(e) => {
        if (e.deltaY) step(e.deltaY > 0 ? 1 : -1);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          step(1);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          step(-1);
        }
      }}
    >
      {glassLight && <canvas ref={rimRef} className="wp-rim-canvas" aria-hidden="true" />}
      <button
        type="button"
        className="wp-preview"
        onFocus={(e) => {
          // 仅键盘 Tab 聚焦时切预览；鼠标点击聚焦不切换文字，保证按下去的内容就是抬手点中的内容
          if (e.currentTarget.matches(':focus-visible')) setPreviewing(true);
        }}
        aria-label={`${UI.appName}：${top.text}。${top.kind === 'overdue' ? '点击查看全部已过期事项' : '点击展开待办清单'}`}
        onClick={openList}
      >
        <StatusLamp tone={tone} pulsing={top.kind === 'reading'} />
        <span key={showPreview ? current.id : top.text} className="wp-capsule-text wp-capsule-tick" title={text}>
          <span>{showPreview ? current.title : top.text}</span>
          {showPreview && (
            <small>
              {[current.groupName, due, `${index + 1}/${preview.length}`].filter(Boolean).join(' · ')}
            </small>
          )}
        </span>
      </button>
      {showPreview && current ? (
        <span className="wp-capsule-arrows" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="wp-icon-btn wp-icon-btn--tiny"
            aria-label={`打开「${current.title}」详情`}
            title="打开此待办详情"
            onClick={() => onClick(current.id)}
          >
            <ArrowUpRight aria-hidden="true" size={14} />
          </button>
          {preview.length > 1 && (
            <>
              <button
                type="button"
                className="wp-icon-btn wp-icon-btn--tiny"
                aria-label="上一条"
                onClick={() => step(-1)}
              >
                <ChevronLeft aria-hidden="true" size={15} />
              </button>
              <button
                type="button"
                className="wp-icon-btn wp-icon-btn--tiny"
                aria-label="下一条"
                onClick={() => step(1)}
              >
                <ChevronRight aria-hidden="true" size={15} />
              </button>
            </>
          )}
        </span>
      ) : null}
    </div>
  );
}
