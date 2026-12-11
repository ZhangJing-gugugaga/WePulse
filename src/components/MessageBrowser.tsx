/**
 * 本地历史（首轮最小）：按群 + 时间浏览原话，并支持「补建为待办」。
 *
 * 补建后的待办带原话与来源，参与合并去重（重读不重复）。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { GroupView, MsgItem } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { toAppError, UI, FEEDBACK } from '../lib/labels';
import { formatDateTime, fromLocalInput } from '../lib/format';

export interface MessageBrowserProps {
  groups: GroupView[];
  onRebuilt?: (todoId: string) => void;
}

export function MessageBrowser({ groups, onRebuilt }: MessageBrowserProps): React.ReactElement {
  const [groupId, setGroupId] = useState<string>('');
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');
  const [items, setItems] = useState<MsgItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>('');
  const [rebuilding, setRebuilding] = useState<number | null>(null);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [dueDraft, setDueDraft] = useState<string>('');
  const [tip, setTip] = useState<string>('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const args: {
        groupId?: string;
        from?: string;
        to?: string;
        keyword?: string;
        limit?: number;
      } = { limit: 100 };
      if (groupId) args.groupId = groupId;
      const f = fromLocalInput(from);
      if (f) args.from = f;
      const t = fromLocalInput(to);
      if (t) args.to = t;
      if (keyword.trim()) args.keyword = keyword.trim();
      const res = await invokeCmd('msg_search', args);
      setItems(res.items);
      setTotal(res.total);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [groupId, from, to, keyword]);

  useEffect(() => {
    void load();
  }, [load]);

  const startRebuild = (m: MsgItem): void => {
    setRebuilding(m.id);
    setTitleDraft(m.text.slice(0, 40));
    setDueDraft('');
  };

  const confirmRebuild = async (m: MsgItem): Promise<void> => {
    const title = titleDraft.trim();
    if (!title) return;
    try {
      const args: { messageId: number; title: string; dueAtLocal?: string; dueHasClock?: boolean } = {
        messageId: m.id,
        title,
      };
      const due = fromLocalInput(dueDraft);
      if (due) {
        args.dueAtLocal = due;
        args.dueHasClock = true;
      }
      const detail = await invokeCmd('todo_rebuild_from_message', args);
      setTip(FEEDBACK.rebuilt);
      setRebuilding(null);
      onRebuilt?.(detail.id);
      await load();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  return (
    <div className="wp-msgbrowser">
      <div className="wp-msgbrowser-filters">
        <label className="wp-field">
          <span className="wp-field-label">群</span>
          <select className="wp-input" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            <option value="">全部已选群</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <label className="wp-field">
          <span className="wp-field-label">从</span>
          <input
            type="datetime-local"
            className="wp-input"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">到</span>
          <input
            type="datetime-local"
            className="wp-input"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label className="wp-field wp-field--grow">
          <span className="wp-field-label">关键词</span>
          <input
            className="wp-input"
            value={keyword}
            placeholder="搜原话里的词"
            onChange={(e) => setKeyword(e.target.value)}
          />
        </label>
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void load()}>
          查找
        </button>
      </div>

      <div className="wp-msgbrowser-head">
        <span>共 {total} 条</span>
        {tip ? <span className="wp-copy-tip">{tip}</span> : null}
      </div>

      {error ? <div className="wp-error">{error}</div> : null}
      {loading ? <div className="wp-muted">正在查找…</div> : null}

      <ul className="wp-msg-list">
        {items.map((m) => (
          <li key={m.id} className="wp-msg">
            <div className="wp-msg-meta">
              <span className="wp-msg-sender">{m.senderName ?? '未知发言人'}</span>
              <span className="wp-msg-time">{formatDateTime(m.sentAtLocal)}</span>
              {m.hasTodo ? <span className="wp-tag wp-tag--origin">已有待办</span> : null}
              {m.withdrawn ? <span className="wp-tag wp-tag--status">已撤回</span> : null}
              {m.isSystem ? <span className="wp-tag wp-tag--muted">系统消息</span> : null}
              {!m.textDecoded ? <span className="wp-tag wp-tag--muted">内容未能解析</span> : null}
            </div>
            <div className="wp-msg-text">{m.withdrawn ? '（这条消息已被撤回）' : m.text}</div>

            {rebuilding === m.id ? (
              <div className="wp-msg-rebuild">
                <input
                  className="wp-input"
                  value={titleDraft}
                  maxLength={120}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  aria-label="待办标题"
                />
                <input
                  type="datetime-local"
                  className="wp-input"
                  value={dueDraft}
                  onChange={(e) => setDueDraft(e.target.value)}
                  aria-label="截止时间（可不填）"
                />
                <div className="wp-msg-rebuild-actions">
                  <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => setRebuilding(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="wp-btn wp-btn--primary wp-btn--tiny"
                    onClick={() => void confirmRebuild(m)}
                    disabled={!titleDraft.trim()}
                  >
                    保存为待办
                  </button>
                </div>
              </div>
            ) : (
              <div className="wp-msg-actions">
                <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => startRebuild(m)}>
                  {UI.rebuilt}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {!loading && items.length === 0 ? <div className="wp-muted">没有找到符合条件的原话</div> : null}
    </div>
  );
}
