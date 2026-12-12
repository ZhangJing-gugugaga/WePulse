/**
 * 底部快速新增：输入 + 回车保存。草稿由 store 持有，主动收起后仍保留。
 */

import React, { useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { UI } from '../lib/labels';

export interface QuickAddProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (title: string) => Promise<boolean>;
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

  const [saving, setSaving] = useState(false);

  return (
    <form
      className="wp-quickadd"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!draft.trim() || saving) return;
        inputRef.current?.focus();
        setSaving(true);
        try {
          await onSubmit(draft);
        } finally {
          setSaving(false);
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
          if (e.nativeEvent.isComposing || e.keyCode === 229) e.stopPropagation();
          if (e.key === 'Enter' && e.repeat) e.preventDefault();
        }}
      />
      <button type="submit" className="wp-btn wp-btn--primary wp-btn--tiny" aria-label="保存待办" title="保存待办" disabled={saving || !draft.trim()}>
        <ArrowUp size={16} />
      </button>
    </form>
  );
}
