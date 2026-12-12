/**
 * 引导第 5 步：开始读取 → 看首批结果 → 打开待办。
 *
 * 读取中显示进度；读完后显示覆盖范围；旧事项提供「归档今天之前的」。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { CoverageView, ReadStateView, TodoItem } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { listenEvent } from '../../ipc/events';
import { EVT } from '../../ipc/contract';
import { PHASE_LABEL, toAppError, UI } from '../../lib/labels';
import { daysAgo, formatDateTime, startOfToday, toIsoLocal } from '../../lib/format';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

export interface StepDoneProps {
  firstDays: number;
  onFinish: () => void;
  onBack: () => void;
}

export function StepDone({ firstDays, onFinish, onBack }: StepDoneProps): React.ReactElement {
  const [read, setRead] = useState<ReadStateView | null>(null);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  const loadResult = useCallback(async () => {
    try {
      const [cov, list] = await Promise.all([
        invokeCmd('coverage_list', {}),
        invokeCmd('todo_list', { bucket: 'mine', limit: 100 }),
      ]);
      setCoverages(cov);
      setTodos(list.items.filter(t => t.origin !== 'manual'));
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  }, []);

  useEffect(() => {
    void invokeCmd('read_state', {})
      .then((r) => {
        setRead(r);
        setStarted(r.running);
      })
      .catch(() => {
        /* 状态拿不到时按未开始处理 */
      });
  }, [loadResult]);

  useEffect(() => {
    const off1 = listenEvent(EVT.readProgress, () => {
      void invokeCmd('read_state', {}).then(setRead).catch(() => {
        /* 忽略 */
      });
    });
    const off2 = listenEvent(EVT.readFinished, (report) => {
      setStarted(true);
      if (!report.ok) setError(report.error?.userMessage ?? '部分群未能读取，请查看各群进度后重试。');
      void invokeCmd('read_state', {}).then(setRead).catch(() => {
        /* 忽略 */
      });
      void loadResult();
    });
    return () => {
      off1();
      off2();
    };
  }, [loadResult]);

  const start = async (): Promise<void> => {
    setError('');
    try {
      setStarted(true);
      await invokeCmd('read_start', {
        trigger: 'manual',
        from: toIsoLocal(daysAgo(firstDays)),
      });
      const r = await invokeCmd('read_state', {});
      setRead(r);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const archiveOld = async (): Promise<void> => {
    try {
      const res = await invokeCmd('todo_archive_before', { beforeLocal: toIsoLocal(startOfToday()) });
      setTip(`已归档 ${res.archived} 条`);
      await loadResult();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const hasOld = todos.some((t) => {
    const created = new Date(t.createdAt).getTime();
    return created < startOfToday().getTime();
  });

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">开始读取</h2>
      <p className="wp-step-desc">
        我们会读取你选中的群最近 {firstDays} 天的消息，找出需要你处理的事。
      </p>

      {error ? (
        <div className="wp-card wp-card--warn">
          <div className="wp-card-title">{error}</div>
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void start()}>
              重试
            </button>
            <DiagnosticCopy />
          </div>
        </div>
      ) : null}

      {!error && !started && !read?.running ? (
        <div className="wp-step-inline">
          <button type="button" className="wp-btn wp-btn--primary" onClick={() => void start()}>
            开始读取
          </button>
        </div>
      ) : null}

      {read?.running ? (
        <div className="wp-card">
          <div className="wp-card-title">
            正在读取（{read.doneGroups}/{read.totalGroups} 个群）
          </div>
          <ul className="wp-read-list">
            {read.perGroup.map((g) => (
              <li key={g.groupId} className="wp-read-item">
                <span className="wp-read-group">{g.groupName}</span>
                <span className="wp-read-phase">{g.error ? g.error.userMessage : PHASE_LABEL[g.phase]}</span>
                {g.readTo ? <span className="wp-read-to">读到 {formatDateTime(g.readTo)}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {started && !read?.running && !error && <>
      <div className="wp-card">
        <div className="wp-card-title">各群实际读到的时间</div>
        {coverages.length === 0 ? (
          <div className="wp-muted">还没有读到任何内容</div>
        ) : (
          <ul className="wp-cov-list">
            {coverages.map((c) => (
              <li key={c.groupId} className="wp-cov-item">
                <span className="wp-cov-name">{c.groupName}</span>
                <span className="wp-cov-range">
                  {formatDateTime(c.coveredFrom)} ~ {formatDateTime(c.coveredTo)}
                </span>
                {c.gaps.length > 0 ? (
                  <span className="wp-cov-gap">缺 {c.gaps.length} 段</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">当前群待办（{todos.length} 条）</div>
        {todos.length === 0 ? (
          <div className="wp-muted">这次没有找到需要你处理的事</div>
        ) : (
          <ul className="wp-result-list">
            {todos.slice(0, 8).map((t) => (
              <li key={t.id} className="wp-result-item">
                {t.title}
              </li>
            ))}
          </ul>
        )}
        {hasOld ? (
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void archiveOld()}>
              {UI.archiveBeforeToday}
            </button>
            {tip ? <span className="wp-copy-tip">{tip}</span> : null}
          </div>
        ) : null}
      </div>

      </>}
      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onFinish} disabled={!started || !!error || read?.running === true}>
          打开待办清单
        </button>
      </div>
    </div>
  );
}
