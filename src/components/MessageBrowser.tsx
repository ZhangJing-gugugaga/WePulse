/**
 * 本机原话、引用与回复核对共用同一会话范围，用户确认后才写入待办。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SkinSelect } from './SkinSelect';
import { Search, MessageSquarePlus, Check, LoaderCircle } from 'lucide-react';
import '../styles/deskExtras.css';
import type { GroupView, MsgDetail, MsgItem, ReplyDirection, CommandMap } from '../ipc/contract';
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
  const [direction, setDirection] = useState<ReplyDirection | undefined>();
  const [detail, setDetail] = useState<MsgDetail | null>(null);
  const [saved, setSaved] = useState<{id:string; title:string} | null>(null);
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
    if (!offset) { setItems([]); setTotal(0); setDetail(null); }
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
        replyDirection: direction,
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
  }, [groupId, from, to, keyword, scope, noScope, direction]);

  useEffect(() => {
    setRebuilding(null);
    setSaved(null);
    setDetail(null);
    setTip('');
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

  const openTodo = async (id: string) => {
    setError('');
    try {
      await invokeCmd('island_show_panel', { todoId: id });
    } catch (e) { setError(toAppError(e).userMessage); }
  };

  const inspect = async (m: MsgItem) => {
    if (detail?.id === m.id) { setDetail(null); return; }
    const current = ticket.current;
    setSaving(true);
    setError('');
    try {
      const result = await invokeCmd('msg_get', { id: m.id });
      if (current !== ticket.current) return;
      setItems(rows => rows.map(row => row.id === result.id ? result : row));
      setDetail(result);
    } catch (e) {
      if (current === ticket.current) { setDetail(null); setError(toAppError(e).userMessage); }
    } finally { setSaving(false); }
  };

  const ignore = async (id: number) => {
    setSaving(true);
    setError('');
    try {
      await invokeCmd('msg_ignore_reply', { id });
      setSaved(null);
      setTip('已忽略这条候选，原话仍可查找');
      await load();
    } catch (e) { setError(toAppError(e).userMessage); }
    finally { setSaving(false); }
  };

  const startRebuild = (m: MsgItem): void => {
    setError('');
    setRebuilding(m.id);
    setTitleDraft(((direction === 'mine' ? '回复' + (m.senderName || '对方') + ' · ' :
      direction === 'followUp' ? '跟进 · ' : '') + m.text).slice(0, 120));
    setDueDraft('');
  };

  const confirmRebuild = async (m: MsgItem): Promise<void> => {
    const title = titleDraft.trim();
    if (!title || saving) return;
    setSaving(true);
    setError('');
    try {
      const args: CommandMap['todo_rebuild_from_message']['args'] = {
        messageId: m.id,
        title,
        replyDirection: direction,
      };
      const due = fromLocalInput(dueDraft);
      if (due) {
        args.dueAtLocal = due;
        args.dueHasClock = true;
      }
      const detail = await invokeCmd('todo_rebuild_from_message', args);
      setSaved({id:detail.id,title:detail.title});
      setTip(direction ? '已关联待办' : FEEDBACK.rebuilt);
      setRebuilding(null);
      onRebuilt?.(detail.id);
      setDetail(null);
      if (direction) await load();
      else setItems(prev => prev.map(row => row.id === m.id ? {...row, hasTodo: true} : row));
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
        <h3>还没有可查看的会话</h3>
        <p className="wp-card-note">在「微信与群聊」勾选群聊或私聊并完成一次读取，就能按时间查找原话。暂停的会话不会显示。</p>
      </div>
    );
  }

  return (
    <div className="wp-msgbrowser">
      <div className="wp-segmented" role="group" aria-label="回复方向">
        {([['全部原话', undefined], ['等我回复', 'mine'], ['等对方回复', 'followUp']] as const).map(([label,value]) =>
          <button type="button" key={label} disabled={saving || rebuilding !== null}
            aria-pressed={direction === value} onClick={() => setDirection(value)}>{label}</button>)}
      </div>
      {direction && <p className="wp-card-note">从所选时段内每个会话最近 2,000 条有效文字中推测，可能遗漏或已回复。核对后才加入「{direction === 'mine' ? '待我处理' : '需跟进'}」，不会自动发消息。</p>}
      <form onSubmit={e => {e.preventDefault(); void load();}}>
        <fieldset className="wp-msgbrowser-filters" disabled={saving || rebuilding !== null}>
        <label className="wp-field">
          <span className="wp-field-label">会话</span>
          <SkinSelect
            className="wp-input"
            aria-label="按会话筛选"
            value={groupId}
            onChange={setGroupId}
            options={[{ value: '', label: '全部启用会话', text: '全部启用会话' }, ...enabled.map((g) => ({ value: g.id, label: g.name, text: g.name }))]}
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

      <div className="wp-msgbrowser-head" role="status">
        <span>共 {total} 条{direction ? '待核对' : ''}</span>
        {tip ? <span className="wp-copy-tip">{tip}</span> : null}
        {saved && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" title={saved.title}
          onClick={() => void openTodo(saved.id)}>打开待办</button>}
      </div>

      {error && rebuilding === null ? <div role="alert" className="wp-error">{error}</div> : null}
      {loading ? <div className="wp-muted">正在查找…</div> : null}

      <ul className="wp-msg-list">
        {items.map((m) => (
          <li key={m.id} className="wp-msg">
            <div className="wp-msg-meta">
              <span className="wp-msg-sender">{m.senderName ?? '未知发言人'}</span>
              <span className="wp-msg-group">{enabled.find(g => g.id === m.groupId)?.name ?? '未知会话'}</span>
              <span className="wp-msg-time">{formatDateTime(m.sentAtLocal)}</span>
              {m.hasTodo ? <span className="wp-history-linked"><Check aria-hidden="true" size={12}/>已有待办</span> : null}
              {m.withdrawn ? <span className="wp-tag wp-tag--status">已撤回</span> : null}
              {m.isSystem ? <span className="wp-tag wp-tag--muted">系统消息</span> : null}
              {!m.textDecoded ? <span className="wp-tag wp-tag--muted">内容未能解析</span> : null}
            </div>
            <div className="wp-msg-text selectable">{m.withdrawn ? '（这条消息已被撤回）' : <Match text={m.text} keyword={keyword.trim()} />}</div>
            {detail?.id === m.id && !m.withdrawn && <div className="wp-msg-context">
              {detail.quote && <p className="selectable">引用{detail.quote.senderName ? ' · ' + detail.quote.senderName : ''}　{detail.quote.text || '原话不可用或已撤回'}</p>}
              {!detail.quote && !detail.todos.length && <p>没有引用或关联待办，可从这条原话补建。</p>}
              {detail.todos.map(t => <button key={t.id} type="button" className="wp-btn wp-btn--ghost"
                onClick={() => void openTodo(t.id)}>打开待办 · {t.title}</button>)}
            </div>}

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
                    {saving ? <LoaderCircle aria-hidden="true" size={15} /> : null}
                    {direction === 'mine' ? '加入待我处理' : direction === 'followUp' ? '加入需跟进' : '保存为待办'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="wp-msg-actions">
                {!m.hasTodo && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving || rebuilding !== null} onClick={() => startRebuild(m)}>
                  <MessageSquarePlus aria-hidden="true" size={14}/>{direction ? '核对并添加' : UI.rebuilt}
                </button>}
                <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" disabled={saving || rebuilding !== null}
                  aria-expanded={detail?.id === m.id} onClick={() => void inspect(m)}>
                  {detail?.id === m.id ? '收起关联' : m.hasTodo ? '查看关联待办' : '查看引用'}
                </button>
                {m.hasTodo && !direction && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny"
                  disabled={saving || rebuilding !== null} onClick={() => startRebuild(m)}>补建另一件事</button>}
                {direction && !m.hasTodo && <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny"
                  disabled={saving || rebuilding !== null} onClick={() => void ignore(m.id)}>忽略</button>}
              </div>
            )}
          </li>
        ))}
      </ul>

      {items.length < total && !loading && !error && rebuilding === null && !saving &&
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void load(items.length)}>
          显示更多（剩余 {total - items.length} 条）
        </button>}
      {!error && !loading && items.length === 0 ? <div className="wp-muted">{direction ? '当前范围内没有待核对的回复' : '没有找到符合条件的原话'}</div> : null}
    </div>
  );
}

function Match({ text, keyword }: { text: string; keyword: string }) {
  const at = keyword ? text.toLowerCase().indexOf(keyword.toLowerCase()) : -1;
  if (at < 0) return text;
  return <>{text.slice(0,at)}<mark>{text.slice(at,at+keyword.length)}</mark>{text.slice(at+keyword.length)}</>;
}
