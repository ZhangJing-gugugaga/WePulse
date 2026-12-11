/**
 * 行内显式双按钮：疑似完成 / 待确认 / 疑似转派。
 *
 * 纪律（DESIGN.md）：不藏进二级菜单，直接在任务行展示。
 */

import React from 'react';

export interface ConfirmPairProps {
  primaryLabel: string;
  secondaryLabel: string;
  onPrimary: () => void;
  onSecondary: () => void;
  disabled?: boolean;
  /** 无障碍描述，说明这两个按钮针对哪一条 */
  ariaLabel?: string;
}

export function ConfirmPair({
  primaryLabel,
  secondaryLabel,
  onPrimary,
  onSecondary,
  disabled = false,
  ariaLabel,
}: ConfirmPairProps): React.ReactElement {
  return (
    <span className="wp-confirm-pair" role="group" aria-label={ariaLabel ?? '确认或否认'}>
      <button
        type="button"
        className="wp-btn wp-btn--primary wp-btn--tiny"
        onClick={(e) => {
          e.stopPropagation();
          onPrimary();
        }}
        disabled={disabled}
      >
        {primaryLabel}
      </button>
      <button
        type="button"
        className="wp-btn wp-btn--ghost wp-btn--tiny"
        onClick={(e) => {
          e.stopPropagation();
          onSecondary();
        }}
        disabled={disabled}
      >
        {secondaryLabel}
      </button>
    </span>
  );
}
