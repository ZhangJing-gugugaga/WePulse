/**
 * 静默细条态。
 *
 * 贴顶时是一根 120×6 的灰白小浮条；有异常或过期时透出微弱状态色。
 * 悬停停留 180–250ms 后由 IslandShell 展开为轻胶囊（防误触）。
 */

import React from 'react';
import type { Tone } from '../ipc/contract';

export interface StripProps {
  tone: Tone;
  anchor: 'top' | 'left' | 'right' | 'bottom';
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onClick: () => void;
  onDragStart?: (e: React.PointerEvent<HTMLDivElement>) => void;
}

export function Strip({
  tone,
  anchor,
  onPointerEnter,
  onPointerLeave,
  onClick,
  onDragStart,
}: StripProps): React.ReactElement {
  return (
    <div
      className={`wp-strip wp-strip--${anchor} wp-strip--${tone}`}
      role="button"
      tabIndex={0}
      aria-label="WePulse 待办入口，悬停展开"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onClick={onClick}
      onPointerDown={onDragStart}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <span className="wp-strip-bar" aria-hidden="true" />
    </div>
  );
}
