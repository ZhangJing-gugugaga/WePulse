import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, FileUp, MessageSquareText, X } from 'lucide-react';
import type { AppError, ChatFileBatch, ChatFileStatus } from './ipc/contract';
import { invokeCmd } from './ipc/client';
import { draftKey as key, toIsoLocal } from './lib/format';
import type { ChatDraft } from './lib/chatDraft';
import { useStore } from './state/store';
import './styles/chatDraft.css';

type Row = ChatDraft & { selected: boolean; saved?: boolean };
const blank: Row = { title:'', evidence:'', reason:'自行补充', day:'', time:'', selected:false };

export function ChatDraftDialog() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('wepulse:paste-chat', show);
    return () => window.removeEventListener('wepulse:paste-chat', show);
  }, []);
  return open ? <Editor close={() => setOpen(false)} /> : null;
}

function Editor({ close }: {close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dispatch, reload } = useStore();
  const [text, setText] = useState('');
  const [date, setDate] = useState(() => toIsoLocal(new Date()).slice(0,10));
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [existing, setExisting] = useState(new Set<string>());
  const [file, setFile] = useState<ChatFileBatch | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [alias, setAlias] = useState('');
  const [watch, setWatch] = useState<ChatFileStatus | null>(null);
  const [page, setPage] = useState(0);
  const size = 100;
  const batch = file?.messages.slice(page * size, (page + 1) * size);
  const pages = Math.ceil((file?.messages.length ?? 0) / size);
  const timeLabel = (v:string | null) => v ? v.slice(5,16).replace('T',' ') : '等待检查';
  const saved = rows?.filter(row => row.saved).length ?? 0;
  const selected = rows?.filter(row => row.selected && !row.saved) ?? [];
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('textarea')?.focus();
    return () => el.close();
  }, []);

  useEffect(() => {
    if (busy || rows) return;
    let active = true;
    const refresh = () => void invokeCmd('chat_file',{op:'status'}).then(r=>{
      if (active) setWatch(r.status);
    }).catch(()=>{ if (active) setNotice('未能获取文件检查状态，请重新打开。'); });
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {active=false; window.clearInterval(timer);};
  }, [busy, rows]);

  async function operate(op: 'pick'|'enable'|'stop'|'check') {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const r = await invokeCmd('chat_file', {op: op === 'enable' ? 'enableWithSources' : op, token:token ?? undefined, alias}, op==='pick'?600000:30000);
      setWatch(r.status);
      if (op==='pick' && r.batch) {
        setPage(Math.max(0,Math.ceil(r.batch.messages.length / size)-1));
        setFile(r.batch.plain ? null : r.batch);
        if (r.batch.plain) setText(r.batch.plain);
        setAlias('');
        setToken(r.token);
      } else if (op==='enable' || op==='stop') {
        setToken(null);
      }
    } catch (error) {
      setNotice((error as AppError).userMessage || '请检查文件后重试。');
    } finally { setBusy(false); }
  }

  async function preview() {
    if (busy || (!file && (!text.trim() || !date))) return;
    if (!file && !/^\d{4}-\d\d-\d\d$/.test(date)) { setNotice('请核对发言日期。'); return; }
    setBusy(true);
    setNotice('');
    try {
      const { suggestPastedTasks, suggestFileTasks } = await import('./lib/chatDraft');
      if (batch && batch.reduce((sum,m)=>sum+m.text.length,0)>160000) {
        setNotice('本批文字过长，请按较短时段导出后重试。');
        return;
      }
      const pasted = batch ? null : suggestPastedTasks(text, new Date(date+'T12:00:00'));
      if (pasted?.error) { setNotice(pasted.error); return; }
      const suggestions = batch ? suggestFileTasks(batch) : pasted!.rows;
      if (suggestions.length>500) {
        setNotice('一次最多核对 500 件事，请缩短消息范围。');
        return;
      }
      const names = new Set<string>();
      let offset = 0;
      for (;;) {
        const page = await invokeCmd('todo_list', { ...(batch ? {includeDone:true} : {bucket:'mine' as const}), limit:200, offset });
        for (const item of page.items) {
          if (item.id.startsWith('chat-')) names.add('id:' + item.id.slice(5));
          if (item.bucket==='mine') names.add(key({ title:item.title,
            day:item.dueAtLocal?.slice(0,10) ?? '', time:item.dueHasClock ? item.dueAtLocal?.slice(11,16) ?? '' : '' }));
        }
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
      }
      setExisting(names);
      if (pasted?.stamped) setNotice(`已按 ${pasted.stamped} 条发言的时间整理，涉及 ${pasted.days} 天。请核对原句。`);
      setRows(suggestions.map(row => ({ ...row, selected:false, saved:!!row.chatKey && names.has('id:'+row.chatKey) })));
    } catch {
      setNotice('暂时无法整理。文字还在，请稍后重试。');
    } finally { setBusy(false); }
  }

  function change(index:number, patch: Partial<Row>) {
    setNotice('');
    setRows(old => old?.map((row,i) => i===index ? { ...row, ...patch } : row) ?? null);
  }

  async function save() {
    if (!rows || !selected.length || busy) return;
    const names = new Set<string>();
    for (const row of selected) {
      const name = key(row);
      if (!name || names.has(name) || existing.has(name)) {
        setNotice('请补全标题，同名且截止时间相同的事项请核对或取消勾选。');
        return;
      }
      if (row.day && !/^\d{4}-\d\d-\d\d$/.test(row.day)) { setNotice('请核对截止日期。'); return; }
      if (row.time && !row.day) {setNotice('请为填写了时间的事项选择日期。');return;}
      names.add(name);
    }
    setBusy(true);
    setNotice('');
    let count = 0;
    try {
      for (const row of selected) {
        const when = row.day ? new Date(row.day + 'T' + (row.time || '00:00')) : null;
        await invokeCmd('todo_create_manual', {
          title: row.title.trim(), chatKey:row.chatKey,
          ...(when ? { dueAtLocal:toIsoLocal(when), dueHasClock:!!row.time } : {}),
        });
        change(rows.indexOf(row), { saved:true, selected:false });
        setExisting(old => new Set(old).add(key(row)));
        count++;
      }
      dispatch({ type:'setBanner', banner:{ text:'已添加 ' + count + ' 条到待我处理', tone:'neutral' } });
      close();
    } catch (err) {
      setNotice('已保存 ' + (saved + count) + ' 条。' + ((err as AppError).userMessage || '其余勾选项还在，请核对后重试。'));
    } finally {
      setBusy(false);
      if (count) void reload();
    }
  }

  return <dialog className="wp-import" ref={dialog} aria-labelledby="chat-heading"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header>
      {rows && (!saved || file) ? <button type="button" aria-label="返回消息" disabled={busy} onClick={() => {setRows(null);setNotice('');}}><ArrowLeft aria-hidden="true" size={17}/></button>
        : <MessageSquareText aria-hidden="true" size={18}/>}
      <h2 id="chat-heading">{rows ? '核对待办' : '从聊天记录整理'}</h2>
      <button type="button" title="关闭并清空临时内容" aria-label="关闭并清空临时内容" onClick={close} disabled={busy}><X aria-hidden="true" size={17}/></button>
    </header>
    <div className="wp-import-body">
      {!rows ? <>
        {watch?.group && <section className="wp-file-info">
          <strong>跟踪文件 · {watch.group}</strong>
          <p>每 30 秒检查一次文件，已添加 {watch.added} 条给 @{watch.alias} 的事项。</p>
          <p>上次成功 {timeLabel(watch.checked)} · 记录更新 {timeLabel(watch.changed)}</p>
          {watch.problem && <p role="alert">{watch.problem}</p>}
          <div><button type="button" disabled={busy} onClick={()=>operate('check')}>立即检查</button>
            <button type="button" disabled={busy} onClick={()=>operate('stop')}>停止跟踪</button></div>
        </section>}
        <button className="wp-file-pick" type="button" disabled={busy} onClick={()=>operate('pick')}>
          <FileUp aria-hidden="true" size={16}/>{file ? '换一份记录' : '导入聊天记录'}
        </button>
        {file ? <>
          <section className="wp-file-info">
            <strong>{file.privateChat ? '私聊 · ' : ''}{file.group || '微信分享记录 · 请核对来源'}</strong>
            <p>{file.messages.length} 条文字 · 已跳过 {file.skipped} 条非文字或重复记录</p>
            {batch?.length ? <p>{batch[0]?.sent} 至 {batch.at(-1)?.sent}</p> : null}
            {pages>1 && <div>
              <button type="button" disabled={busy || !page} onClick={()=>setPage(page-1)}>更早</button>
              <span>第 {page+1} / {pages} 批</span>
              <button type="button" disabled={busy || page+1>=pages} onClick={()=>setPage(page+1)}>更晚</button>
            </div>}
            {batch?.length ? <details><summary>查看本批 {batch.length} 条文字</summary>
              {batch.map((m,i)=><p key={i}>{m.sent} {m.sender}<br/>{m.text}</p>)}</details> : null}
            <button type="button" disabled={busy} onClick={()=>{setFile(null);setToken(null);setNotice('');}}>返回粘贴</button>
          </section>
          {token && <section className="wp-file-info">
            <strong>自动收下新指派</strong>
            <p>需要本机程序持续更新同一文件。只跟踪新增的 @你 指派，尝试合并紧随其后的明确改期。每句依据在本机保留前 500 字，标题和群名随备份导出。已有记录请分批整理。不会直读微信。</p>
            <label>我的群昵称<input maxLength={48} disabled={busy} value={alias} onChange={e=>setAlias(e.target.value)} placeholder="不含 @"/></label>
            <button type="button" disabled={busy || !alias.trim()} onClick={()=>operate('enable')}>{watch?.group ? '替换原跟踪文件' : '开启后台跟踪'}</button>
          </section>}
          {file.privateChat ? <p>私聊只在本机整理这份文件，不会开启后台跟踪。</p> :
            !token && !watch?.group && <p>本次只整理所选记录。持续跟踪需要文件带有账号和群标识。</p>}
        </> : <>
        <p>在 Alpha 导出中心选择一个微信会话，导出 ChatLab JSON 或 JSONL，再点「导入聊天记录」。支持 16 MiB 以内、最多 2 万条文字。私聊需含双方成员信息。</p>
        <p>也可粘贴消息，或选择微信分享包、文本文件。只在本机整理，核对后才保存勾选的待办。</p>
        <textarea maxLength={16000} aria-label="聊天消息" placeholder="粘贴聊天消息，带完整发言时间的记录可以跨天" disabled={busy} value={text}
          onPaste={event => {
            const box = event.currentTarget;
            if (box.value.length - (box.selectionEnd - box.selectionStart) + event.clipboardData.getData('text/plain').replace(/\r\n/g,'\n').length > 16000) {
              event.preventDefault();
              setNotice('超过 16000 字，本次未粘贴。请分批复制，避免丢失消息。');
            }
          }}
          onChange={e=>{setText(e.target.value);setNotice('');}}/>
        <label>默认发言日期<input type="date" required value={date} disabled={busy} onChange={e=>setDate(e.target.value)} /></label>
        <p>优先按每条消息的发言时间推算“明天”。没有日期的请按天粘贴，只在本机整理。</p>
        </>}
      </> : <>
        <p>{rows.length ? '勾选你要做的事，核对标题和截止时间。只保存勾选的标题与时间。' : '没有找出明确的行动。可以返回修改消息，或手动补一条。'}</p>
        {rows.map((row,i)=><fieldset key={i} disabled={busy || row.saved}>
          <label><input type="checkbox" checked={row.selected || !!row.saved} onChange={e=>change(i,{selected:e.target.checked})}/>
            {row.saved ? '已添加' : existing.has(key(row)) ? '清单已有同名同时间事项' : row.reason}</label>
          {row.evidence && <details><summary>核对原句</summary><p>{row.evidence}</p></details>}
          <input aria-label={'标题 '+(i+1)} maxLength={120} placeholder="写下要做的事" value={row.title} onChange={e=>change(i,{title:e.target.value})}/>
          <div><input aria-label={'截止日期 '+(i+1)} type="date" value={row.day} onChange={e=>change(i,{day:e.target.value})}/>
          <input aria-label={'截止时间 '+(i+1)} type="time" value={row.time} onChange={e=>change(i,{time:e.target.value})}/></div>
        </fieldset>)}
        <button type="button" className="wp-import-extra" disabled={busy} onClick={()=>setRows([...rows,{...blank,selected:true}])}>＋ 补一条</button>
      </>}
    </div>
    {notice && <p role="alert">{notice}</p>}
    <footer>
      <span>{rows ? '存为本机手记' : file ? '按每条发言时间识别' : text.length + ' / 16000'}</span>
      <button type="button" className="wp-import-primary" disabled={busy || (rows ? !selected.length : file ? !batch?.length : !text.trim() || !date)}
        onClick={rows ? save : preview}>{rows && <Check aria-hidden="true" size={15}/>}{busy ? '处理中…' : rows ? '添加所选 · ' + selected.length : file ? '整理本批' : '整理待办'}</button>
    </footer>
  </dialog>;
}
