import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, MessageSquareText, X } from 'lucide-react';
import { invokeCmd } from './ipc/client';
import { toIsoLocal } from './lib/format';
import type { ChatDraft } from './lib/chatDraft';
import { useStore } from './state/store';
import './styles/chatDraft.css';

type Row = ChatDraft & { selected: boolean; saved?: boolean };
const blank: Row = { title:'', evidence:'', reason:'自行补充', day:'', time:'', selected:false };
const key = (s:string) => s.trim().replace(/[\s，。！？!?,]/gu,'').toLowerCase();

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
  const saved = rows?.filter(row => row.saved).length ?? 0;
  const selected = rows?.filter(row => row.selected && !row.saved) ?? [];
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('textarea')?.focus();
    return () => el.close();
  }, []);

  async function preview() {
    if (!text.trim() || !date || busy) return;
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) { setNotice('请核对发言日期。'); return; }
    setBusy(true);
    setNotice('');
    try {
      const { suggestTasks } = await import('./lib/chatDraft');
      const suggestions = suggestTasks(text, new Date(date+'T12:00:00'));
      const names = new Set<string>();
      let offset = 0;
      for (;;) {
        const page = await invokeCmd('todo_list', { bucket:'mine', limit:200, offset });
        for (const item of page.items) names.add(key(item.title));
        offset += page.items.length;
        if (!page.items.length || offset >= page.total) break;
      }
      setExisting(names);
      setRows(suggestions.map(row => ({ ...row, selected:false })));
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
      const name = key(row.title);
      if (!name || names.has(name) || existing.has(name)) {
        setNotice('请补全标题，已在清单里或重复的事项请改名或取消勾选。');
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
          title: row.title.trim(),
          ...(when ? { dueAtLocal:toIsoLocal(when), dueHasClock:!!row.time } : {}),
        });
        change(rows.indexOf(row), { saved:true, selected:false });
        setExisting(old => new Set(old).add(key(row.title)));
        count++;
      }
      dispatch({ type:'setBanner', banner:{ text:'已添加 ' + count + ' 条到待我处理', tone:'neutral' } });
      close();
    } catch {
      setNotice('已保存 ' + (saved + count) + ' 条。其余勾选项还在，请核对后重试。');
    } finally {
      setBusy(false);
      if (count) void reload();
    }
  }

  return <dialog className="wp-import" ref={dialog} aria-labelledby="chat-heading"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header>
      {rows && !saved ? <button type="button" aria-label="返回消息" disabled={busy} onClick={() => {setRows(null);setNotice('');}}><ArrowLeft size={17}/></button>
        : <MessageSquareText size={18}/>}
      <h2 id="chat-heading">{rows ? '核对待办' : '从群消息整理'}</h2>
      <button type="button" title="关闭并清空临时内容" aria-label="关闭并清空临时内容" onClick={close} disabled={busy}><X size={17}/></button>
    </header>
    <div className="wp-import-body">
      {!rows ? <>
        <p>从微信复制消息，按同一天的发言分批粘贴。仅在本机分析，关闭后清空原文。</p>
        <textarea maxLength={16000} aria-label="群消息" placeholder="例如，明天上午十点前发新版报价" disabled={busy} value={text} onChange={e=>setText(e.target.value)}/>
        <label>发言日期<input type="date" required value={date} disabled={busy} onChange={e=>setDate(e.target.value)} /></label>
        <p>用来判断“明天”等时间。不会自动读取群聊。</p>
      </> : <>
        <p>{rows.length ? '勾选你要做的事，核对标题和截止时间。只保存勾选的标题与时间。' : '没有找出明确的行动。可以返回修改消息，或手动补一条。'}</p>
        {rows.map((row,i)=><fieldset key={i} disabled={busy || row.saved}>
          <label><input type="checkbox" checked={row.selected || !!row.saved} onChange={e=>change(i,{selected:e.target.checked})}/>
            {row.saved ? '已添加' : existing.has(key(row.title)) ? '清单已有同名事项' : row.reason}</label>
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
      <span>{rows ? '存为本机手记' : text.length + ' / 16000'}</span>
      <button type="button" className="wp-import-primary" disabled={busy || (rows ? !selected.length : !text.trim() || !date)}
        onClick={rows ? save : preview}>{rows && <Check size={15}/>}{busy ? '处理中…' : rows ? '添加所选 · ' + selected.length : '整理待办'}</button>
    </footer>
  </dialog>;
}
