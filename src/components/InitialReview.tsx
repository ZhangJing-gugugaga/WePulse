import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCmd } from '../ipc/client';
import { EVT, type InitialCandidate } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { toAppError } from '../lib/labels';
import './initialReview.css';

/** A selection is a snapshot. Never silently substitute fresh rows while the user is reviewing. */
export function InitialReview({ runId }: { runId?: string | null }): React.ReactElement | null {
  const [items, setItems] = useState<InitialCandidate[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const version = useRef(0);
  const load = useCallback(async () => {
    const seq = ++version.current;
    try {
      const result = await invokeCmd('initial_review', { runId: runId || undefined });
      if (version.current === seq) setItems(result);
    } catch (e) {
      if (version.current === seq) setMessage(toAppError(e).userMessage);
    }
  }, [runId]);
  useEffect(() => {
    if (open || busy) return;
    void load();
    const off = listenEvent(EVT.todosChanged, () => void load());
    return () => { version.current++; off(); };
  }, [open, busy, load]);
  const close = () => { setOpen(false); setSelected([]); };
  const confirm = async () => {
    if (busy || !selected.length) return;
    setBusy(true);
    try {
      const next = await invokeCmd('initial_review', { runId: runId || undefined,
        selected: items.filter(item => selected.includes(item.id)) });
      setItems(next);
      setMessage(`已将 ${selected.length} 项移至「回看」，可随时重新打开。`);
    } catch (e) {
      setMessage(toAppError(e).userMessage);
    } finally { close(); setBusy(false); }
  };
  if (!items.length && !message) return null;
  return <section className="wp-review" onKeyDown={e => {
    if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) close(); }
  }}>
    {message && <div role="status">{message} <button type="button" onClick={() => { setMessage(''); void load(); }}>知道了</button></div>}
    {items.length > 0 && <button type="button" aria-expanded={open} disabled={busy}
      onClick={() => open ? close() : setOpen(true)}>{open ? '收起' : '核对'}首读中的 {items.length} 条旧事项</button>}
    {open && <>
      <p>仅列出首读当天之前发出、未设期限且未经处理的事项。移至回看不会标为完成。</p>
      {Array.from(new Set(items.map(t => t.day))).map(day => {
        const rows = items.filter(t => t.day === day);
        const ids = rows.map(t => t.id);
        return <details key={day}><summary>{day} · {ids.filter(id => selected.includes(id)).length}/{ids.length}</summary>
          <button type="button" disabled={busy} onClick={() => setSelected([...new Set([...selected,...ids])])}>全选本日</button>
          <button type="button" disabled={busy} onClick={() => setSelected(selected.filter(id => !ids.includes(id)))}>清空本日</button>
          {rows.map(t => <label key={t.id}>
        <input type="checkbox" checked={selected.includes(t.id)} disabled={busy}
          onChange={e => setSelected(e.currentTarget.checked ? [...selected, t.id] : selected.filter(id => id !== t.id))}/>
        <span><small>{t.day}</small> {t.title}</span>
      </label>)}
        </details>;
      })}
      <footer><button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="button" disabled={busy || !selected.length} onClick={() => void confirm()}>
          {busy ? '正在移动…' : `将 ${selected.length} 项移至回看`}</button></footer>
    </>}
  </section>;
}
