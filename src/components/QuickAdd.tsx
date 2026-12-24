/**
 * 按需快速新增：自然语言实时解析提醒时间 / 截止时间，保存当下明确反馈。
 *
 * - 「提醒我…」默认设为提醒时间，绝不顺手改写成对方的交付截止。
 * - 无法识别具体钟点时在输入框旁给出快捷选时或「仅记文字」确认。
 */

import React, { useMemo, useRef, useState } from 'react';
import { AlarmClock, ArrowUp, CalendarClock, X } from 'lucide-react';
import type { IsoLocal } from '../ipc/contract';
import { UI } from '../lib/labels';
import { fromLocalInput, toIsoLocal, toLocalInput } from '../lib/format';
import { formatReminderStamp, parseQuickAdd } from '../lib/quickAddParser';
import type { QuickAddOptions } from '../state/queries';

export interface QuickAddProps {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (title: string, options?: QuickAddOptions) => Promise<boolean>;
}

export function QuickAdd({
  draft,
  onDraftChange,
  onSubmit,
}: QuickAddProps): React.ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [manualRemindIso, setManualRemindIso] = useState<IsoLocal | null>(null);
  const [ignoreParsedTime, setIgnoreParsedTime] = useState(false);
  const [asDeadline, setAsDeadline] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerValue, setPickerValue] = useState('');

  const parsed = useMemo(() => parseQuickAdd(draft), [draft]);

  const effectiveRemindIso: IsoLocal | undefined = ignoreParsedTime
    ? undefined
    : manualRemindIso ?? parsed.remindAt;

  const effectiveDueIso: IsoLocal | undefined = ignoreParsedTime
    ? undefined
    : asDeadline && effectiveRemindIso
      ? effectiveRemindIso
      : parsed.dueAtLocal;

  const activeTimeIso = effectiveRemindIso ?? effectiveDueIso;
  const activeTimeLabel = activeTimeIso ? formatReminderStamp(activeTimeIso) : '';

  const resetLocalState = () => {
    setManualRemindIso(null);
    setIgnoreParsedTime(false);
    setAsDeadline(false);
    setPickerOpen(false);
    setPickerValue('');
  };

  const applyOffsetSeconds = (seconds: number) => {
    const iso = toIsoLocal(new Date(Date.now() + seconds * 1000));
    setManualRemindIso(iso);
    setIgnoreParsedTime(false);
    setPickerOpen(false);
    setPickerValue(toLocalInput(iso));
  };

  const applyTomorrowMorning = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    const iso = toIsoLocal(d);
    setManualRemindIso(iso);
    setIgnoreParsedTime(false);
    setPickerOpen(false);
    setPickerValue(toLocalInput(iso));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || saving) return;
    inputRef.current?.focus();
    setSaving(true);
    try {
      const titleToSave = !ignoreParsedTime && (effectiveRemindIso || effectiveDueIso)
        ? parsed.title || draft.trim()
        : draft.trim();
      const opts: QuickAddOptions = {
        ...(effectiveRemindIso
          ? {
              remindAt: effectiveRemindIso,
              remindOnly: !effectiveDueIso,
              remindTarget: titleToSave,
            }
          : {}),
        ...(effectiveDueIso
          ? {
              dueAtLocal: effectiveDueIso,
              dueHasClock: true,
            }
          : {}),
      };
      const ok = await onSubmit(titleToSave, opts);
      if (ok) resetLocalState();
    } finally {
      setSaving(false);
    }
  };

  const showClarify = draft.trim().length > 0 && !activeTimeIso && (parsed.needsTimeClarification || ignoreParsedTime);

  return (
    <form className="wp-quickadd-wrap" onSubmit={handleSubmit}>
      <div className="wp-quickadd">
        <input
          autoFocus
          ref={inputRef}
          className="wp-input wp-quickadd-input"
          type="text"
          maxLength={120}
          value={draft}
          placeholder="如：明天下午三点提醒我找小林要数据，回车保存"
          aria-label={UI.quickAddPlaceholder}
          onChange={(e) => {
            onDraftChange(e.target.value);
            if (!e.target.value.trim()) resetLocalState();
            else if (ignoreParsedTime) setIgnoreParsedTime(false);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) e.stopPropagation();
            if (e.key === 'Enter' && e.repeat) e.preventDefault();
          }}
        />
        <button
          type="submit"
          className="wp-btn wp-btn--primary wp-btn--tiny"
          aria-label="保存待办"
          title="保存待办"
          disabled={saving || !draft.trim()}
        >
          <ArrowUp aria-hidden="true" size={16} />
        </button>
      </div>

      {activeTimeIso && (
        <div className="wp-quickadd-parsed" role="status">
          <span className="wp-quickadd-chip">
            {effectiveRemindIso ? <AlarmClock aria-hidden="true" size={13} /> : <CalendarClock aria-hidden="true" size={13} />}
            <span>
              {effectiveRemindIso ? `${activeTimeLabel} 提醒我` : `截止 ${activeTimeLabel}`}
            </span>
          </span>
          {parsed.title && parsed.title !== draft.trim() && (
            <span className="wp-quickadd-clean-title" title={parsed.title}>
              事项：{parsed.title}
            </span>
          )}
          <span className="wp-quickadd-parsed-acts">
            <button
              type="button"
              className="wp-text-act"
              onClick={() => {
                setPickerValue(toLocalInput(activeTimeIso));
                setPickerOpen((v) => !v);
              }}
            >
              改时间
            </button>
            {effectiveRemindIso && (
              <button
                type="button"
                className="wp-text-act"
                onClick={() => setAsDeadline((v) => !v)}
                title="默认仅设提醒，不把提醒当成对方交付截止"
              >
                {asDeadline ? '含交付截止' : '仅提醒我'}
              </button>
            )}
            <button
              type="button"
              className="wp-icon-btn wp-icon-btn--tiny"
              aria-label="不设提醒，仅记文字"
              title="不设提醒，仅记文字"
              onClick={() => {
                setIgnoreParsedTime(true);
                setManualRemindIso(null);
                setPickerOpen(false);
              }}
            >
              <X aria-hidden="true" size={12} />
            </button>
          </span>
        </div>
      )}

      {showClarify && (
        <div className="wp-quickadd-clarify" role="status">
          <div className="wp-quickadd-clarify-text">
            {ignoreParsedTime
              ? '当前只记下文字，未设提醒。'
              : parsed.clarificationHint ?? '未识别出具体提醒时间，请选时间或只记文字。'}
          </div>
          <div className="wp-quickadd-presets">
            <button type="button" className="wp-text-act" onClick={() => applyOffsetSeconds(10)}>
              10 秒后测试
            </button>
            <button type="button" className="wp-text-act" onClick={() => applyOffsetSeconds(3600)}>
              1 小时后
            </button>
            <button type="button" className="wp-text-act" onClick={applyTomorrowMorning}>
              明天 09:00
            </button>
            <button
              type="button"
              className="wp-text-act"
              onClick={() => setPickerOpen((v) => !v)}
            >
              选时间
            </button>
          </div>
        </div>
      )}

      {pickerOpen && (
        <div className="wp-quickadd-picker">
          <input
            type="datetime-local"
            className="wp-input wp-input--tiny"
            aria-label="自选提醒时间"
            value={pickerValue}
            onChange={(e) => {
              const val = e.target.value;
              setPickerValue(val);
              const iso = fromLocalInput(val);
              if (iso) {
                setManualRemindIso(iso);
                setIgnoreParsedTime(false);
              }
            }}
          />
          <button
            type="button"
            className="wp-btn wp-btn--ghost wp-btn--tiny"
            onClick={() => setPickerOpen(false)}
          >
            确定
          </button>
        </div>
      )}
    </form>
  );
}
