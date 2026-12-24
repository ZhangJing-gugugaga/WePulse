/**
 * 本地历史（首轮最小）：按群 + 时间浏览原话，并支持「补建为待办」。
 *
 * 历史由当前帐号启用的群限定。补建时保留所选原话的来源。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SkinSelect } from './SkinSelect';
import { Search, MessageSquarePlus, Check, LoaderCircle } from 'lucide-react';
import '../styles/deskExtras.css';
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [rebuilding, setRebuilding] = useState<number | null>(null);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [dueDraft, setDueDraft] = useState<string>('');
  const [tip, setTip] = useState<string>('');

  const [saving, setSaving] = useState(false);
  const ticket = useRef(0);
  const pending = useRef<number | undefined>(undefined);
  const enabled = groups.filter(g => g.selected && !g.paused && g.policy !== 'paused' && g.policy !== 'intelOnly');
  const scope = JSON.stringify(enabled.map(g => g.id));
  const noScope = !enabled.length;
  const load = useCallback(async (offset = 0) => {
    window.clearTimeout(pending.current);
    const current = ++ticket.current;
    setLoading(true);
    setError('');
    if (!offset) { setItems([]); setTotal(0); }
    try {
      if (noScope) return;
      const start = fromLocalInput(from);
      const end = fromLocalInput(to);
      if (start && end && Date.parse(start) > Date.parse(end)) {
        setError('开始时间晚于结束时间，请重新选择');
        return;
      }
      const result = await invokeCmd('msg_search', {
        groupId: groupId || undefined,
        from: start,
        to: end,
        keyword: keyword.trim() || undefined,
        limit: 50,
        offset,
      });
      if (ticket.current !== current) return;
      setItems(prev => {
        if (!offset) return result.items;
        const seen = new Set(prev.map(m => m.id));
        return [...prev, ...result.items.filter(m => !seen.has(m.id))];
      });
      setTotal(result.total);
    } catch (e) {
      if (ticket.current === current) {
        const failure = toAppError(e);
        setError([failure.userMessage, failure.nextAction].filter(Boolean).join('。'));
      }
    } finally {
      if (ticket.current === current) setLoading(false);
    }
  }, [groupId, from, to, keyword, scope, noScope]);

  useEffect(() => {
    setRebuilding(null);
    setLoading(true);
    setItems([]);
    setTotal(0);
    pending.current = window.setTimeout(() => void load(), 180);
    return () => { window.clearTimeout(pending.current); ticket.current++; };
  }, [load]);
  useEffect(() => {
    if (!tip) return;
    const timer = setTimeout(() => setTip(''), 3500);
    return () => clearTimeout(timer);
  }, [tip]);

  const startRebuild = (m: MsgItem): void => {
    setError('');
    setRebuilding(m.id);
    setTitleDraft(m.text.slice(0, 120));
    setDueDraft('');
  };

  const confirmRebuild = async (m: MsgItem): Promise<void> => {
    const title = titleDraft.trim();
    if (!title || saving) return;
    setSaving(true);
    setError('');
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
      setItems(prev => prev.map(row => row.id === m.id ? {...row, hasTodo: true} : row));
    } catch (e) {
      const failure = toAppError(e);
      setError([failure.userMessage, failure.nextAction].filter(Boolean).join('。'));
    } finally {
      setSaving(false);
    }
  };

  if (noScope) {
    return (
      <div className="wp-card wp-history-empty">
        <Search aria-hidden="true" size={24} />
        <h3>还没有可查看的群</h3>
        <p className="wp-card-note">在「微信与群聊」勾选群并完成一次读取后，就能在这里按时间查找原话。暂停的群不会显示。</p>
      </div>
    );
  }

  return (
    <div className="wp-msgbrowser">
      <form onSubmit={e => {e.preventDefault(); void load();}}>
        <fieldset className="wp-msgbrowser-filters" disabled={rebuilding !== null}>
        <label className="wp-field">
          <span className="wp-field-label">群</span>
          <SkinSelect
            className="wp-input"
            aria-label="按会话筛选"
            value={groupId}
            onChange={setGroupId}
            options={[{ value: '', label: '全部启用群', text: '全部启用群' }, ...enabled.map((g) => ({ value: g.id, label: g.name, text: g.name }))]}
          />
        </label>
        <div className="wp-date-range">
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
        </div>
        <label className="wp-field wp-field--grow">
          <span className="wp-field-label">关键词</span>
          <input
            className="wp-input"
            value={keyword}
            placeholder="搜原话里的词"
            onChange={(e) => setKeyword(e.target.value)}
          />
        </label>
        <button type="submit" className="wp-btn wp-btn--primary">
          <Search aria-hidden="true" size={14}/>查找
        </button>
        </fieldset>
      </form>

      <div className="wp-msgbrowser-head">
        <span>共 {total} 条</span>
        {tip ? <span className="wp-copy-tip">{tip}</span> : null}
      </div>

      {error && rebuilding === null ? <div role="alert" className="wp-error">{error}</div> : null}
      {loading ? <div className="wp-muted">正在查找…</div> : null}

      <ul className="wp-msg-list">
        {items.map((m) => (
          <li key={m.id} className="wp-msg">
            <div className="wp-msg-meta">
              <span className="wp-msg-sender">{m.senderName ?? '未知发言人'}</span>
              <span className="wp-msg-group">{enabled.find(g => g.id === m.groupId)?.name ?? '未知群'}</span>
              <span className="wp-msg-time">{formatDateTime(m.sentAtLocal)}</span>
              {m.hasTodo ? <span className="wp-history-linked"><Check aria-hidden="true" size={12}/>已有待办</span> : null}
              {m.withdrawn ? <span className="wp-tag wp-tag--status">已撤回</span> : null}
              {m.isSystem ? <span className="wp-tag wp-tag--muted">系统消息</span> : null}
              {!m.textDecoded ? <span className="wp-tag wp-tag--muted">内容未能解析</span> : null}
            </div>
            <div className="wp-msg-text selectable">{m.withdrawn ? '（这条消息已被撤回）' : m.text}</div>

            {m.withdrawn || m.isSystem || !m.textDecoded ? null : rebuilding === m.id ? (
              <div className="wp-msg-rebuild">
                {error && <div role="alert" className="wp-error">{error}</div>}
                <label>待办标题
                <input
                  autoFocus
                  className="wp-input"
                  value={titleDraft}
                  maxLength={120}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  aria-label="待办标题"
                /></label>
                <label>截止时间（可不填）
                <input
                  type="datetime-local"
                  className="wp-input"
                  value={dueDraft}
                  onChange={(e) => setDueDraft(e.target.value)}
                  aria-label="截止时间（可不填）"
                /></label>
                <div className="wp-msg-rebuild-actions">
                  <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving} onClick={() => { setRebuilding(null); setError(''); }}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="wp-btn wp-btn--primary wp-btn--tiny"
                    onClick={() => void confirmRebuild(m)}
                    disabled={saving || !titleDraft.trim()}
                  >
                    {saving ? <LoaderCircle aria-hidden="true" size={15} /> : null} 保存为待办
                  </button>
                </div>
              </div>
            ) : (
              <div className="wp-msg-actions">
                <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving || rebuilding !== null} onClick={() => startRebuild(m)}>
                  <MessageSquarePlus aria-hidden="true" size={14}/>{m.hasTodo ? '补建另一件事' : UI.rebuilt}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {items.length < total && !loading && !error &&
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void load(items.length)}>
          显示更多（剩余 {total - items.length} 条）
        </button>}
      {!error && !loading && items.length === 0 ? <div className="wp-muted">没有找到符合条件的原话</div> : null}
    </div>
  );
}
