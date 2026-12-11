/**
 * 底部快速新增：输入 + 回车保存。草稿由 store 持有，失焦收起后仍保留。
 */

import React, { useRef } from 'react';
import { UI } from '../lib/labels';

export interface QuickAddProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (title: string) => void;
  /** 点击输入框时请求窗口取得焦点（No-Activate 窗口只有这里允许取焦点） */
  onRequestFocus?: () => void;
}

export function QuickAdd({
  draft,
  onDraftChange,
  onSubmit,
  onRequestFocus,
}: QuickAddProps): React.ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <form
      className="wp-quickadd"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.trim()) {
          onSubmit(draft);
        }
      }}
    >
      <input
        ref={inputRef}
        className="wp-input wp-quickadd-input"
        type="text"
        maxLength={120}
        value={draft}
        placeholder={UI.quickAddPlaceholder}
        aria-label={UI.quickAddPlaceholder}
        onChange={(e) => onDraftChange(e.target.value)}
        onPointerDown={() => onRequestFocus?.()}
        onKeyDown={(e) => {
          // 输入框内的 Esc 只收起面板，不清空草稿
          if (e.key === 'Escape') {
            e.stopPropagation();
            inputRef.current?.blur();
          }
        }}
      />
      <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny" disabled={!draft.trim()}>
        保存
      </button>
    </form>
  );
}
