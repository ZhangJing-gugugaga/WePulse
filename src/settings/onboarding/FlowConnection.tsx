import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCmd } from '../../ipc/client';
import type { CommandArgs, CommandResult } from '../../ipc/contract';
import { toAppError } from '../../lib/labels';

type View = CommandResult<'flow_watch'>;

export function FlowConnection(): React.ReactElement {
  const [view, setView] = useState<View>();
  const [port, setPort] = useState('17870');
  const [token, setToken] = useState('');
  const [alias, setAlias] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const run = useCallback(async (args: CommandArgs<'flow_watch'>) => {
    const seq = ++request.current;
    if (args.op !== 'status') { setBusy(true); setError(''); }
    try {
      const next = await invokeCmd('flow_watch', args, 30000);
      if (seq !== request.current) return;
      setView(next);
      setToken('');
      if (args.op === 'stop') setAlias('');
      setError('');
    } catch (e) {
      if (seq === request.current) setError(toAppError(e).userMessage);
    } finally {
      if (seq === request.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run({ op: 'status' });
    return () => { request.current++; };
  }, [run]);
  useEffect(() => {
    if (!view?.alias || busy || view.paused) return;
    const timer = window.setInterval(() => void run({ op: 'status' }), 5000);
    return () => window.clearInterval(timer);
  }, [view?.alias, view?.paused, busy, run]);

  const summary = view?.alias ? (view.paused ? '已暂停' : view.problem ? '等待重试' : '定时检查中') : '可选';
  return <details className="wp-flow" open={view?.name ? true : undefined}>
    <summary>通过 WeFlow 同步一个群 <span>{summary}</span></summary>
    <p>仅适用于这台电脑上已能查看该群消息的 WeFlow 1.4.1。每 30 秒检查一次，能补读的范围取决于它已同步的记录。</p>
    {!view?.name ? <>
      <p>打开 WeFlow「数据集成中心」，开启 HTTP 接入，添加本机应用。只选目标群，勾选「授权账号信息」「会话列表」「消息分页」。把一次性显示的应用凭据填在这里。</p>
      <div className="wp-flow-fields">
        <label className="wp-field wp-field--grow">应用凭据
          <input className="wp-input" type="password" autoComplete="off" value={token} placeholder="wfi_…"
            disabled={busy} onChange={e => setToken(e.target.value)} /></label>
        <label className="wp-field">端口
          <input className="wp-input" type="number" min={1024} max={65535} value={port}
            disabled={busy} onChange={e => setPort(e.target.value)} /></label>
      </div>
      <div className="wp-card-actions">
        <button type="button" className="wp-btn" disabled={busy || !token.trim() || !Number.isInteger(+port) || +port < 1024 || +port > 65535}
          onClick={() => void run({ op: 'discover', token, port: +port })}>核对授权群聊</button>
        {!view && error && <button type="button" className="wp-btn" onClick={() => void run({ op: 'stop' })}>清除本机连接</button>}
      </div>
    </> : <>
      <p><strong>{view.name}</strong> · {view.suffix}</p>
      {view.ticket ? <>
        <label className="wp-field">我在群里的昵称
          <input className="wp-input" value={alias} maxLength={48} disabled={busy} onChange={e => setAlias(e.target.value)} /></label>
        <p>请先核对同名群。开启后，部分明确 @ 你或要求全员执行的文字会成为本机待办。标题和群名会随清单备份。凭据由 Windows 加密保存。</p>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--primary" disabled={busy || !alias.trim()}
            onClick={() => void run({ op: 'enable', alias, ticket: view.ticket! })}>确认并开启同步</button>
          <button type="button" className="wp-btn" disabled={busy} onClick={() => void run({ op: 'stop' })}>取消</button>
        </div>
      </> : <>
        <p>群昵称 {view.alias} · 累计新增 {view.added} 条待办，其中补查找回 {view.recovered} 条</p>
        <p role="status">{view.busy ? '正在补读…' : view.checked
          ? `已查至 ${view.through}，近期时段读到 ${view.lastCount} 条消息（含重复检查）`
          : '尚未完成首次检查'}</p>
        <div className="wp-card-actions">
          {!view.paused && <button type="button" className="wp-btn wp-btn--primary" disabled={busy || view.busy}
            onClick={() => void run({ op: 'check' })}>立即检查</button>}
          <button type="button" className="wp-btn" disabled={busy}
            onClick={() => void run({ op: view.paused ? 'resume' : 'pause' })}>{view.paused ? '恢复并补读' : '暂停同步'}</button>
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy}
            onClick={() => void run({ op: 'stop' })}>断开连接</button>
        </div>
        <p>会分段复查最近 24 小时，不早于开启时间。断开会清除本机凭据，保留已有待办。要撤销应用权限，请在 WeFlow 中撤销。</p>
      </>}
    </>}
    {busy && <p role="status">正在核对本机数据…</p>}
    {(error || view?.problem) && <p role="alert">{error || view?.problem}</p>}
  </details>;
}
