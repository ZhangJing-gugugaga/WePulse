/**
 * 底部快速新增：输入 + 回车保存。草稿由 store 持有，失焦收起后仍保留。
 */

import React, { useRef } from 'react';
import { ArrowUp } from 'lucide-react';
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
        autoFocus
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
          if (e.key === 'Enter' && e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); }
        }}
      />
      <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny" aria-label="保存待办" title="保存待办" disabled={!draft.trim()}>
        <ArrowUp size={16} />
      </button>
    </form>
  );
}
