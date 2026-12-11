/**
 * 引导第 1 步：看示例。
 *
 * 用一条标明「示例」的待办，让成员先试一遍展开原话、完成和撤销。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { TodoDetail } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { formatDue } from '../../lib/format';

const SAMPLE_TITLE = '【示例】把报价单发给小陈';

export interface StepExampleProps {
  onNext: () => void;
}

export function StepExample({ onNext }: StepExampleProps): React.ReactElement {
  const [sample, setSample] = useState<TodoDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>('');
  const [tip, setTip] = useState<string>('');

  const ensureSample = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const created = await invokeCmd('todo_create_manual', { title: SAMPLE_TITLE });
      setSample(created);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void ensureSample();
  }, [ensureSample]);

  const complete = async (): Promise<void> => {
    if (!sample) return;
    try {
      const d = await invokeCmd('todo_complete', { id: sample.id, mode: 'user' });
      setSample(d);
      setTip('已标记完成，可以点「撤销」试一下');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const undo = async (): Promise<void> => {
    if (!sample) return;
    try {
      const d = await invokeCmd('todo_undo', { id: sample.id });
      setSample(d);
      setTip('已撤销，这条又回到清单里');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">先看一条示例</h2>
      <p className="wp-step-desc">
        这是一条标着「示例」的待办，用的是假数据，不会进入你的正式清单。先试一下完成和撤销。
      </p>

      {error ? <div className="wp-error">{error}</div> : null}

      {sample ? (
        <div className="wp-sample-card">
          <div className="wp-sample-badge">{UI.sampleBadge}</div>
          <div className="wp-sample-title">{sample.title}</div>
          <div className="wp-sample-meta">
            <span className="wp-tag wp-tag--time">
              {formatDue(sample.dueAtLocal, sample.dueHasClock) || '时间未知'}
            </span>
            <span className="wp-tag wp-tag--origin">手工</span>
          </div>
          <div className="wp-sample-actions">
            <button
              type="button"
              className="wp-btn wp-btn--primary"
              onClick={() => void complete()}
              disabled={busy || sample.status === 'done'}
            >
              {UI.done}
            </button>
            <button
              type="button"
              className="wp-btn wp-btn--ghost"
              onClick={() => void undo()}
              disabled={busy || sample.status !== 'done'}
            >
              {UI.undo}
            </button>
          </div>
          {tip ? <div className="wp-sample-tip">{tip}</div> : null}
        </div>
      ) : (
        <div className="wp-muted">正在准备示例…</div>
      )}

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext}>
          看明白了，下一步
        </button>
      </div>
    </div>
  );
}
