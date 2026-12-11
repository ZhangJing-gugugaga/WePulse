/**
 * 一键复制诊断信息（成员遇到问题时的唯一求助动作）。
 *
 * 诊断内容由后端生成（已脱敏：无群名、无聊天原文、无密钥），这里只负责复制与反馈。
 */

import React, { useState } from 'react';
import { invokeCmd } from '../ipc/client';
import { writeClipboard } from '../lib/clipboard';
import { toAppError, UI } from '../lib/labels';

export interface DiagnosticCopyProps {
  /** 按钮文案，默认「复制诊断信息」 */
  label?: string;
  variant?: 'primary' | 'ghost';
}

type CopyState = 'idle' | 'copying' | 'ok' | 'fail';

export function DiagnosticCopy({
  label = UI.copyDiag,
  variant = 'ghost',
}: DiagnosticCopyProps): React.ReactElement {
  const [state, setState] = useState<CopyState>('idle');
  const [tip, setTip] = useState<string>('');

  const handleCopy = async (): Promise<void> => {
    setState('copying');
    try {
      const res = await invokeCmd('diag_text', {});
      const ok = await writeClipboard(res.text);
      if (ok) {
        setState('ok');
        setTip(UI.diagCopied);
      } else {
        setState('fail');
        setTip(UI.copyFailed);
      }
    } catch (e) {
      const err = toAppError(e);
      setState('fail');
      setTip(`${err.userMessage}（${err.nextAction}）`);
    }
  };

  return (
    <span className="wp-diag">
      <button
        type="button"
        className={`wp-btn ${variant === 'primary' ? 'wp-btn--primary' : 'wp-btn--ghost'}`}
        onClick={() => void handleCopy()}
        disabled={state === 'copying'}
      >
        {label}
      </button>
      {state === 'ok' || state === 'fail' ? (
        <span className={state === 'ok' ? 'wp-diag-tip wp-diag-tip--ok' : 'wp-diag-tip wp-diag-tip--fail'}>
          {tip}
        </span>
      ) : null}
    </span>
  );
}
