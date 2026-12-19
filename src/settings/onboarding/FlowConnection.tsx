import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invokeCmd } from '../../ipc/client';
import type { CommandArgs, CommandResult, WxDetect } from '../../ipc/contract';
import { hostMessage } from './needsPathSetup';
import { toAppError } from '../../lib/labels';

type View = CommandResult<'flow_watch'>;

export function FlowConnection({ detected }: { detected: WxDetect|null }): React.ReactElement {
  const [directories, setDirectories] = useState<CommandResult<'wx_accounts'>>();
  const [dirError, setDirError] = useState('');
  const [saving, setSaving] = useState(false);
  const [room, setRoom] = useState('');
  const [history, setHistory] = useState(false);
  const dirRequest = useRef(0);
  const choose = useCallback(async (choice?: string) => {
    const seq = ++dirRequest.current;
    setSaving(true);
    setDirError('');
    try {
      const next = await invokeCmd('wx_accounts', choice === undefined ? {} : { choice }, 180_000);
      if (seq === dirRequest.current) setDirectories(next);
    } catch {
      if (seq === dirRequest.current) {
        setDirectories(undefined);
        setDirError('目录已变化或暂时无法访问，请重新检测。');
      }
    } finally {
      if (seq === dirRequest.current) setSaving(false);
    }
  }, []);
  useEffect(() => {
    setDirectories(undefined);
    setDirError('');
    if (detected?.accountCount) void choose();
    return () => { dirRequest.current++; };
  }, [detected, choose]);
  const [view, setView] = useState<View>();
  const [port, setPort] = useState('17870');
  const [token, setToken] = useState('');
  const [alias, setAlias] = useState('');
  const [external, setExternal] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const run = useCallback(async (args: CommandArgs<'flow_watch'>) => {
    const seq = ++request.current;
    if (args.op !== 'status') { setBusy(true); setError(''); }
    try {
      const timeout = args.op === 'status' ? 10000 : args.op === 'pickCopy' ? 600000 : 120000;
      const next = await invokeCmd('flow_watch', args, timeout);
      if (seq !== request.current) return;
      setView(next);
      if (args.op !== 'status') {
        setToken('');
        if (args.op === 'pickCopy' || args.op === 'cancel') { setRoom(''); setHistory(false); }
        if (args.op === 'stop' || args.op === 'cancel') setAlias('');
        setError('');
      }
    } catch (e) {
      if (seq === request.current) {
        const issue = toAppError(e);
        setError(issue.code === 'INVALID_ARG' ? issue.userMessage : [issue.userMessage, issue.nextAction].join(' '));
      }
    } finally {
      if (seq === request.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run({ op: 'status' });
    return () => { request.current++; };
  }, [run]);
  useEffect(() => {
    if (busy || view?.ticket || view?.groups?.length || (!view?.alias && !view?.host) || view?.paused) return;
    const timer = window.setInterval(() => void run({ op: 'status' }), 5000);
    return () => window.clearInterval(timer);
  }, [view?.alias, view?.paused, view?.ticket, view?.groups?.length, view?.host, busy, run]);

  const host = (view?.alias ? view.managed : !external) ? view?.host : null;
  const hostFailure = host === 'timeout' || host === 'failed' || host === 'exited';
  const status = hostMessage(host);
  const summary = view?.paused ? '已暂停' : hostFailure ? '启动失败' : host === 'starting' ? '启动中'
    : view?.alias ? (view.problem ? '等待重试' : '定时检查中') : host === 'ready' ? '服务已就绪' : '可选';
  const selected = directories?.entries.find(d => d.id === directories.selected);
  const copy = view?.copy;
  const selecting = !!view?.groups?.length;
  return <>
    {dirError && <p role="alert">{dirError}</p>}
    {!!directories?.entries.length && !view?.alias && !view?.ticket && !selecting &&
      <fieldset className="wp-accounts" disabled={busy || saving}>
        <legend>选择账号目录</legend>
        {directories.entries.map((d, index) => <label key={d.id}>
          <input type="radio" name="wx-directory" value={d.id} checked={d.id === directories.selected}
            onChange={() => void choose(d.id)} />
          <span>账号 {index+1} · <bdi>{d.label}</bdi>
            <small>{d.hasStorage ? '有数据目录' : '未发现数据目录'}{d.modified && ' · 目录修改于 ' + d.modified}</small>
          </span>
        </label>)}
        {directories.stale && <p role="alert">原目录已不可用，请重新选择。</p>}
        {selected && <>
          <p role="status">已记住目录 {selected.label}。尚未核实微信登录身份，未开启直读。</p>
          <p>如有本机授权副本，请选与此账号目录同名、包含 db_storage 的独立文件夹。将检查副本并列出群聊，选群确认后才提取消息。请确认你有权使用这些数据。</p>
          <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--primary" onClick={() => void run({op:'pickCopy',ticket:selected.id})}>选择并检查授权副本</button>
            <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void choose('')}>清除选择</button>
          </div>
        </>}
      </fieldset>}
    {selecting && <section className="wp-flow">
      <label className="wp-field">选择副本中的一个群
        <select className="wp-input" disabled={busy} value={room} onChange={e => setRoom(e.target.value)}>
          <option value="">请选择群聊</option>
          {view.groups.map(g => <option value={g.ticket} key={g.ticket}>{g.name} · …{g.suffix}</option>)}
        </select>
      </label>
      <label className="wp-field">我在群里的昵称
        <input className="wp-input" disabled={busy} value={alias} maxLength={48} onChange={e => setAlias(e.target.value)}/>
      </label>
      <label className="wp-copy-history"><input type="checkbox" checked={history} disabled={busy} onChange={e => setHistory(e.target.checked)}/>同时整理最近三天的消息</label>
      <p>默认从确认时开始。每 30 秒检查副本变化，副本停止更新就收不到新消息。只在本机识别部分 @你 和全员指派、紧邻改期。每句保留前 500 字，标题和群名随清单备份。</p>
      <div className="wp-card-actions">
        <button type="button" className="wp-btn wp-btn--primary" disabled={busy || !room || !alias.trim()}
          onClick={() => void run({op:history?'enableCopyHistory':'enableCopy',ticket:room,alias})}>确认并跟踪副本</button>
        <button type="button" className="wp-btn" disabled={busy} onClick={() => void run({op:'cancel'})}>取消</button>
      </div>
    </section>}
    {!selecting && <details className="wp-flow" open={view?.name ? true : undefined}>
    <summary>{copy ? '跟踪本机群副本' : '通过 WeFlow 同步一个群'} <span>{summary}</span></summary>
    {status && (!view?.alias || hostFailure || host === 'starting') && <p role={hostFailure ? 'alert' : 'status'}>{status}</p>}
    {!view?.name ? <>
      <p>读取本机微信记录可能存在账号风险。请确认你有权处理这个群的消息。仅在本机识别，不发送消息。</p>
      <div className="wp-card-actions">
        <button type="button" className="wp-btn" disabled={busy} onClick={() => {
          setExternal(false);
          void run({op:'open'});
        }}>打开内置 WeFlow 授权</button>
        <button type="button" className="wp-btn wp-btn--ghost" disabled={busy} aria-pressed={external}
          onClick={() => { setExternal(!external); setToken(''); setError(''); }}>
          {external ? '切回内置服务' : '使用已运行的 WeFlow'}</button>
      </div>
      <p>{external ? '请保持自己的 WeFlow 运行。WePulse 不会代为启动它。' : '内置 WeFlow Lite 1.6.0 需先完成启动。'}
        在「数据集成中心」开启 HTTP 接入，添加本机应用。只选一个账号和目标群，勾选「授权账号信息」「会话列表」「消息分页」，填入应用凭据。</p>
      <div className="wp-flow-fields">
        <label className="wp-field wp-field--grow">应用凭据
          <input className="wp-input" type="password" autoComplete="off" value={token} placeholder="wfi_…"
            disabled={busy} onChange={e => setToken(e.target.value)} /></label>
        <label className="wp-field">端口
          <input className="wp-input" type="number" min={1024} max={65535} value={port}
            disabled={busy} onChange={e => setPort(e.target.value)} /></label>
      </div>
      <div className="wp-card-actions">
        <button type="button" className="wp-btn" disabled={busy || host === 'starting' || !token.trim() || !Number.isInteger(+port) || +port < 1024 || +port > 65535}
          onClick={() => void run({ op: external ? 'discover' : 'discoverManaged', token, port: +port })}>{error ? '重新核对' : '核对授权群聊'}</button>
      </div>
    </> : <>
      <p><strong>{view.name}</strong> · {view.suffix}</p>
      {view.ticket ? <>
        <label className="wp-field">我在群里的昵称
          <input className="wp-input" value={alias} maxLength={48} disabled={busy} onChange={e => setAlias(e.target.value)} /></label>
      <p>确认后每 30 秒检查一次新消息。仅处理部分 @你 或全员指派，尝试合并紧随其后的明确改期。每句依据在本机保留前 500 字。标题和群名随清单备份。凭据由 Windows 加密保存，过期需重新授权。</p>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--primary" disabled={busy || !alias.trim()}
            onClick={() => void run({ op: 'enableWithSources', alias, ticket: view.ticket! })}>确认并开启同步</button>
          <button type="button" className="wp-btn" disabled={busy} onClick={() => void run({ op: 'cancel' })}>取消</button>
        </div>
      </> : <>
        <p>{copy ? '本机数据副本' : view.managed ? '内置 WeFlow' : '已有本机服务'} · 每 30 秒检查一次 · {view.keepSources ? '保留任务原话' : '旧连接不保存原话'}</p>
        <p>群昵称 {view.alias} · 累计新增 {view.added} 条待办{!copy && <span>，其中补查找回 {view.recovered} 条</span>}</p>
        <p role="status">{view.busy ? '正在补读…' : view.checked
          ? `已查至 ${view.through}，近期时段读到 ${view.lastCount} 条消息（含重复检查）`
          : '尚未完成首次检查'}</p>
        <div className="wp-card-actions">
          {view.managed && <button type="button" className="wp-btn" disabled={busy}
            onClick={() => void run({ op: 'open' })}>打开内置 WeFlow 授权</button>}
          {!view.paused && <button type="button" className="wp-btn wp-btn--primary" disabled={busy || view.busy}
            onClick={() => void run({ op: 'check' })}>立即检查</button>}
          <button type="button" className="wp-btn" disabled={busy}
            onClick={() => void run({ op: view.paused ? 'resume' : 'pause' })}>{view.paused ? '恢复并补读' : '暂停同步'}</button>
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy}
            onClick={() => void run({ op: 'stop' })}>断开连接</button>
        </div>
        {copy ? <p>时间只表示副本查询范围。副本更新或每隔约十分钟重查上次进度前 24 小时，最早到你授权的起点。断开会停止检查，保留已生成的待办及原话。</p> :
        <p>查询进度不代表微信已同步完整。分段复查最近 24 小时，不早于开启时间。断开会清除本机凭据和进度，保留已有待办及依据。要撤销应用权限，请在 WeFlow 中撤销。</p>}
      </>}
    </>}
    </details>}
    {busy && <p role="status">正在处理本机连接…</p>}
    {(error || view?.problem) && <p role="alert">{error || view?.problem}</p>}
  </>;
}
