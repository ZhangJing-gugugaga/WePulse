import { finishLabel } from './finish';
/**
 * 引导第 5 步：开始读取 → 看首批结果 → 打开待办。
 *
 * 读取中显示进度，读完按本轮 ID 展示可核对的归档候选。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { Bucket, CoverageView, GroupView, ReadFinishedPayload, ReadStateView, TodoItem } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { listenEvent } from '../../ipc/events';
import { EVT } from '../../ipc/contract';
import { PHASE_LABEL, toAppError } from '../../lib/labels';
import { daysAgo, formatDateTime, toIsoLocal } from '../../lib/format';
import { enabledForTasks, groupLabels } from './groupRules';
import { CoverageList } from '../CoverageList';
import { InitialReview } from '../../components/InitialReview';

export interface StepDoneProps {
  firstDays: number;
  groups: GroupView[];
  onFinish: (bucket?: Bucket) => void;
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
  const [reviewId, setReviewId] = useState<string>();
  const [previewError, setPreviewError] = useState('');
  const [partial, setPartial] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);

  const targets = groups.filter(enabledForTasks);
  const names = groupLabels(groups);
  const refreshPreview = useCallback(async () => {
    const list = await invokeCmd('todo_list', { limit: 500 });
    const groupIds = new Set(groups.filter(enabledForTasks).map(g => g.id));
    setTodos(list.items.filter(t => t.origin !== 'manual' && t.groupId && groupIds.has(t.groupId)));
    setHasMore(list.total > list.items.length);
    setPreviewError('');
  }, [groups]);
  const loadResult = useCallback(async (receipt: ReadFinishedPayload) => {
    setPartial(!receipt.ok);
    setCompleted(receipt.ok);
    try {
      const [cov] = await Promise.all([
        invokeCmd('coverage_list', {}),
        refreshPreview(),
      ]);
      setCoverages(cov.filter(item => groups.some(group => group.id === item.groupId && enabledForTasks(group))));
      setReviewId(receipt.runId);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  }, [groups, refreshPreview]);

  useEffect(() => {
    if (!completed && !partial) return;
    return listenEvent(EVT.todosChanged, () => {
      void refreshPreview().catch(e => setPreviewError(toAppError(e).userMessage));
    });
  }, [completed, partial, refreshPreview]);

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
    setCancelPending(false);
    if (!report.ok) {
      setError(report.error ? report.error.userMessage + '。' + report.error.nextAction : '本次未全部完成。请核对下方记录，已保存的结果会保留。');
    }
    setStarting(true);
    void loadResult(report).finally(() => setStarting(false));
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
        setError(cancelPending ? '已停止读取。已保存的结果会保留，需要时可以重试。' : '没有收到这次读取的完成信息。请重新读取，重复消息会自动跳过。');
      } catch (e) {
        if (!active) return;
        setRunId('');
        setError(toAppError(e).userMessage);
      }
    }, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [runId, cancelPending]);

  const start = async (): Promise<void> => {
    setError('');
    try {
      if (!targets.length) return;
      setStarting(true);
      setCompleted(false);
      setPartial(false);
      setCancelPending(false);
      setReport(null);
      const result = await invokeCmd('read_start', {
        trigger: 'initial', groupIds: targets.map(group => group.id),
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

  const exit = finishLabel(completed, partial, !!read?.running, runId);
  return (
    <div className="wp-step">
      <h2 className="wp-step-title">{completed ? '核对首批结果' : partial ? '核对未完成的会话' : '开始读取'}</h2>
      <p className="wp-step-desc">
        {completed ? '读取已结束。可以到设置里核对各会话读到的时间段，漏掉的地方支持手动补读。'
          : '我们会读取你选中的会话最近 ' + firstDays + ' 天的消息，找出需要你处理的事。'}
      </p>

      {!completed && !partial && !read?.running && <div className="wp-card">
        <div className="wp-card-title">本次将检查 {targets.length} 个会话</div>
        <p className="wp-card-note">{targets.length ? targets.map(g => names.get(g.id)).join('、') : '请返回上一步，选择至少一个未暂停的会话。'}</p>
      </div>}
      {error ? (
        <div className="wp-card wp-card--warn">
          <div className="wp-card-title" role="alert">{error}</div>
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--ghost" disabled={starting || !!runId || read?.running || !targets.length} onClick={() => void start()}>
              重试
            </button>
          </div>
        </div>
      ) : null}

      {runId && !read?.running && <p role="status">正在确认本次读取结果…</p>}
      {runId && <button type="button" className="wp-btn" disabled={cancelPending} onClick={() => {
        setCancelPending(true);
        void invokeCmd('read_cancel', { runId }).catch(e => {
          setCancelPending(false);
          setError(toAppError(e).userMessage);
        });
      }}>{cancelPending ? '正在停止…' : '停止本次读取'}</button>}
      {read?.running ? (
        <div className="wp-card">
          <div className="wp-card-title">
            {read.runId === runId ? '正在读取' : '已有其他读取任务进行中'}（{read.doneGroups}/{read.totalGroups} 个会话）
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

      {(completed || partial) && !read?.running && <>
      <div className="wp-card">
        <div className="wp-card-title">各会话读取记录</div>
        <CoverageList groups={targets} records={coverages} read={read?.runId === reviewId ? read : null}/>
      </div>

      {completed && <InitialReview runId={reviewId}/>}
      <div className="wp-card">
        <div className="wp-card-title">当前会话待办（{todos.length} 条）</div>
        {previewError && <p className="wp-error" role="alert">{previewError} 请打开清单查看最新结果。</p>}
        {hasMore && <p className="wp-card-note">这里只预览所选会话的前 500 条待办，更多内容请打开清单查看。</p>}
        {todos.length === 0 ? (
          <div className="wp-muted">预览中没有会话待办。未同步或待分析的消息仍需核对。</div>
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
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack} disabled={starting || !!runId}>
          上一步
        </button>
        {!error && !completed && !read?.running && !runId && <button type="button" className="wp-btn wp-btn--primary"
          disabled={starting || !read || !targets.length} onClick={() => void start()}>
          {starting ? '请稍候…' : '开始读取'}
        </button>}
        {exit && <button type="button" className="wp-btn wp-btn--primary" onClick={() => {
          const order: Bucket[] = ['mine', 'followUp', 'confirm', 'earlier'];
          const bucket = order.find(b => todos.some(t => t.bucket === b)) ?? 'mine';
          onFinish(bucket);
        }} disabled={starting}>
          {exit}
        </button>}
      </div>
    </div>
  );
}
