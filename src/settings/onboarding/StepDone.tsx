/**
 * 引导第 5 步：开始读取 → 看首批结果 → 打开待办。
 *
 * 读取中显示进度；读完后显示覆盖范围；仅展示结果，批量归档待限定范围后再开放。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { CoverageView, GroupView, ReadFinishedPayload, ReadStateView, TodoItem } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { listenEvent } from '../../ipc/events';
import { EVT } from '../../ipc/contract';
import { PHASE_LABEL, toAppError } from '../../lib/labels';
import { daysAgo, formatDateTime, toIsoLocal } from '../../lib/format';
import { enabledForTasks } from './groupRules';

export interface StepDoneProps {
  firstDays: number;
  groups: GroupView[];
  onFinish: () => void;
  onBack: () => void;
}

export function StepDone({ firstDays, groups, onFinish, onBack }: StepDoneProps): React.ReactElement {
  const [read, setRead] = useState<ReadStateView | null>(null);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [runId, setRunId] = useState('');
  const [report, setReport] = useState<ReadFinishedPayload | null>(null);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  const targets = groups.filter(enabledForTasks);
  const loadResult = useCallback(async () => {
    try {
      const [cov, list] = await Promise.all([
        invokeCmd('coverage_list', {}),
        invokeCmd('todo_list', { bucket: 'mine', limit: 100 }),
      ]);
      setCoverages(cov.filter(item => groups.some(group => group.id === item.groupId && enabledForTasks(group))));
      setTodos(list.items.filter(t => t.origin !== 'manual' && groups.some(g => g.id === t.groupId && enabledForTasks(g))));
      setHasMore(list.total > list.items.length);
      setCompleted(true);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  }, [groups]);

  useEffect(() => {
    let active = true;
    let request = 0;
    const refresh = () => {
      const id = ++request;
      void invokeCmd('read_state', {}).then(next => {
        if (active && request === id) setRead(next);
      }).catch(e => {
        if (active && request === id) setError(toAppError(e).userMessage);
      });
    };
    refresh();
    const off1 = listenEvent(EVT.readProgress, refresh);
    const off2 = listenEvent(EVT.readFinished, result => {
      setReport(result);
      refresh();
    });
    return () => {
      active = false;
      off1();
      off2();
    };
  }, []);

  // 后台任务也会发送读取事件，只有本页发起的任务可以完成引导。
  useEffect(() => {
    if (!runId || report?.runId !== runId) return;
    setRunId('');
    if (!report.ok) {
      setError(report.error?.userMessage ?? '部分群未能读取，请查看各群进度后重试。');
      return;
    }
    setStarting(true);
    void loadResult().finally(() => setStarting(false));
  }, [runId, report, loadResult]);

  // 若窗口重载或事件漏达，先核实读取是否仍在进行，不能把没有回执当成成功。
  useEffect(() => {
    if (!runId) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await invokeCmd('read_state', {});
        if (!active) return;
        setRead(next);
        if (next.running && next.runId === runId) return;
        setRunId('');
        setError('没有收到这次读取的完成信息。请重新读取，重复消息会自动跳过。');
      } catch (e) {
        if (!active) return;
        setRunId('');
        setError(toAppError(e).userMessage);
      }
    }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [runId]);

  const start = async (): Promise<void> => {
    setError('');
    try {
      if (!targets.length) return;
      setStarting(true);
      setCompleted(false);
      const result = await invokeCmd('read_start', {
        trigger: 'manual', groupIds: targets.map(group => group.id),
        from: toIsoLocal(daysAgo(firstDays)),
      });
      setRunId(result.runId);
    } catch (e) {
      const issue = toAppError(e);
      setError(issue.userMessage + '。' + issue.nextAction);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">开始读取</h2>
      <p className="wp-step-desc">
        {completed ? '读取已结束。请核对各群记录的时间范围，缺失的时段可在设置中回溯。'
          : '我们会读取你选中的群最近 ' + firstDays + ' 天的消息，找出需要你处理的事。'}
      </p>

      {!completed && !read?.running && <div className="wp-card">
        <div className="wp-card-title">本次将检查 {targets.length} 个群</div>
        <p className="wp-card-note">{targets.length ? targets.map(g => g.name).join('、') : '请返回上一步，选择至少一个未暂停的群。'}</p>
      </div>}
      {error ? (
        <div className="wp-card wp-card--warn">
          <div className="wp-card-title">{error}</div>
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" disabled={starting || !!runId || read?.running || !targets.length} onClick={() => void start()}>
              重试
            </button>
          </div>
        </div>
      ) : null}

      {!error && !completed && !read?.running && !runId ? (
        <div className="wp-step-inline">
          <button type="button" className="wp-btn wp-btn--primary" disabled={starting || !!runId || read?.running || !targets.length} onClick={() => void start()}>
            开始读取
          </button>
        </div>
      ) : null}

      {runId && !read?.running && <p role="status">正在确认本次读取结果…</p>}
      {read?.running ? (
        <div className="wp-card">
          <div className="wp-card-title">
            {read.runId === runId ? '正在读取' : '已有其他读取任务进行中'}（{read.doneGroups}/{read.totalGroups} 个群）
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

      {!!read?.pendingAnalysis && <p className="wp-card-note">还有 {read.pendingAnalysis} 条记录待分析，结果可能继续更新。</p>}
      {completed && !read?.running && !error && <>
      <div className="wp-card">
        <div className="wp-card-title">各群已记录的首末时间</div>
        {coverages.length === 0 ? (
          <div className="wp-muted">尚未记录可核实的时间范围，请在微信中核对。</div>
        ) : (
          <ul className="wp-cov-list">
            {coverages.map((c) => (
              <li key={c.groupId} className="wp-cov-item">
                <span className="wp-cov-name">{c.groupName}</span>
                <span className="wp-cov-range">
                  {c.coveredFrom && c.coveredTo ? formatDateTime(c.coveredFrom) + ' 至 ' + formatDateTime(c.coveredTo) : '时段未确认'}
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
        {hasMore && <p className="wp-card-note">这里只预览「待我处理」前 100 条中属于所选群的事项，更多内容请打开清单查看。</p>}
        {todos.length === 0 ? (
          <div className="wp-muted">预览中没有群待办。未同步或待分析的消息仍需核对。</div>
        ) : (
          <ul className="wp-result-list">
            {todos.map((t) => (
              <li key={t.id} className="wp-result-item">
                {t.title}
              </li>
            ))}
          </ul>
        )}
      </div>

      </>}
      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onFinish} disabled={starting || !completed || !!error || !!runId || read?.running === true}>
          打开待办清单
        </button>
      </div>
    </div>
  );
}
