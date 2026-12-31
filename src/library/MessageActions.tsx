import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ListPlus, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { MsgDetail, ReplyDirection } from '../ipc/contract';
import { fromLocalInput } from '../lib/format';
import { localStamp, readableError } from './libraryModel';
import { DateField } from './DateField';
import { useAppearance } from '../skins/appearance';

type Props = {
  id: number;
  direction?: ReplyDirection;
  transcript?: string;
  close: () => void;
  notify: (message:string) => void;
  changed: () => void;
  locate?: (id:number) => void;
};

export function MessageActions({id,direction,transcript,close,notify,changed,locate}:Props) {
  const {quoteAbove}=useAppearance();
  const dialog=useRef<HTMLDialogElement>(null);
  const [detail,setDetail]=useState<MsgDetail>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [title,setTitle]=useState('');
  const [due,setDue]=useState('');
  const [extra,setExtra]=useState(false);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    let disposed=false;
    invokeCmd('msg_get',{id}).then(value=>{
      if(disposed) return;
      setDetail(value);
      const draft=!value.withdrawn&&transcript?transcript:value.text.split('\n[引用]')[0]!;
      setTitle(draft.trim().slice(0,120));
    }).catch(e=>{if(!disposed)setError(readableError(e));});
    return ()=>{disposed=true;el.close();};
  },[id,transcript]);
  const save=async()=>{
    if(busy||!title.trim()) return;
    setBusy(true);setError('');
    try{
      const result=await invokeCmd('todo_rebuild_from_message',{messageId:id,title:title.trim(),dueAtLocal:fromLocalInput(due),dueHasClock:!!due,replyDirection:direction});
      changed();
      notify(result.bucket==='followUp'?'已关联到「需跟进」':'已关联待办');
      setDetail(prev=>prev&&({...prev,todos:[...prev.todos.filter(t=>t.id!==result.id),result]}));
      setExtra(false);
    }catch(e){setError(readableError(e));}finally{setBusy(false);}
  };
  const open=(todoId:string)=>void invokeCmd('island_show_panel',{todoId}).then(close).catch(e=>setError(readableError(e)));
  const quote=detail?.quote&&!detail.withdrawn&&<p className="lb-quote">引用 {detail.quote.senderName}　{detail.quote.text||'原话暂不可用'}</p>;
  return <dialog ref={dialog} className="lb-dialog" aria-label="原话与待办" onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===dialog.current)close();}}>
    <div>
      <header><h2>原话与待办</h2><button className="lb-icon" aria-label="关闭" onClick={close}><X/></button></header>
      {detail?<><small>{detail.senderName||'未署名'} · {localStamp(detail.sentAtLocal)}</small>
        {quoteAbove&&quote}
        <p className="lb-origin">{detail.withdrawn?'消息已撤回':detail.text||'暂无正文'}</p>
        {!quoteAbove&&quote}
        {locate&&<button className="lb-link" onClick={()=>locate(id)}>定位到聊天记录 <ArrowUpRight size={14}/></button>}
        {detail.todos.length>0&&<div className="lb-linked"><h3>已关联的待办</h3>{detail.todos.map(t=><button className="lib-btn" key={t.id} onClick={()=>open(t.id)}>{t.title} <ArrowUpRight size={16}/></button>)}</div>}
        {!detail.withdrawn&&!detail.isSystem&&detail.textDecoded&&
          (!detail.todos.length||extra?<form onSubmit={e=>{e.preventDefault();void save();}}>
            <label>待办标题<input autoFocus placeholder="想要完成什么？" value={title} onChange={e=>setTitle(e.target.value)} maxLength={120} required/></label>
            <div className="lb-deadline">截止时间（选填）<DateField label="选择截止时间" withTime value={due} change={setDue}/></div>
            <button className="lib-btn primary" disabled={!title.trim()||busy}><Check size={16}/>{direction==='followUp'?'确认并加入需跟进':direction?'确认并加入待我处理':'加入待办'}</button>
          </form>:!direction&&<button className="lb-link" onClick={()=>{setTitle('');setExtra(true);}}><ListPlus size={15}/> 再拆一件事</button>)}
      </>:!error&&<p>正在查找原话…</p>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </dialog>;
}
