import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, Circle, CircleCheck, ListChecks, LocateFixed, Plus, RotateCcw } from 'lucide-react';
import type { Bucket, MsgItem, ReplyDirection, TodoListResult, TodoItem } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { BUCKET_LABEL } from '../lib/labels';
import { localStamp, readableError } from './libraryModel';
import { MessageActions } from './MessageActions';

interface Props { revision:number; onMessage:(id:number)=>void; notify:(s:string)=>void }
const buckets=Object.keys(BUCKET_LABEL) as Bucket[];
export function TaskList({revision,onMessage,notify}:Props){
  const [bucket,choose]=useState<Bucket>();
  const [direction,review]=useState<ReplyDirection>();
  const [limit,more]=useState(60);
  const [list,setList]=useState<TodoListResult>();
  const [messages,setMessages]=useState<MsgItem[]>([]);
  const [count,setCount]=useState(0);
  const [error,fail]=useState('');
  const [title,edit]=useState('');
  const [action,setAction]=useState<number>();
  const [tick,refresh]=useState(0);
  const [saving,save]=useState(false);
  const [undo,setUndo]=useState<TodoItem>();
  const [loading,wait]=useState(true);
  const changed=()=>refresh(v=>v+1);
  useEffect(()=>{
    let disposed=false;
    wait(true);fail('');
    void (async()=>{
      try{
        if(direction){
          const data=await invokeCmd('msg_search',{replyDirection:direction,limit});
          if(!disposed){setMessages(data.items);setCount(data.total);}
        }else{
          const data=await invokeCmd('todo_list',{bucket,includeDone:bucket==='archived',limit});
          if(!disposed){setList(data);setCount(data.total);}
        }
      }catch(e){if(!disposed){fail(readableError(e));setList(undefined);setMessages([]);}}
      finally{if(!disposed)wait(false);}
    })();
    return ()=>{disposed=true;};
  },[revision,tick,bucket,limit,direction]);
  const act=async(fn:()=>Promise<void>)=>{
    if(saving)return;
    save(true);fail('');
    try{await fn();changed();}catch(e){fail(readableError(e));}finally{save(false);}
  };
  const add=()=>void act(async()=>{
    if(!title.trim())return;
    await invokeCmd('todo_create_manual',{title:title.trim()});edit('');choose(undefined);more(60);notify('已加入待办清单');
  });
  const toggle=(t:TodoItem)=>void act(async()=>{
    if(t.bucket==='archived'){await invokeCmd('todo_reopen',{id:t.id});setUndo(undefined);notify('待办已重新打开');}
    else {await invokeCmd('todo_complete',{id:t.id});setUndo(t);}
  });
  const locate=async(t:TodoItem)=>{
    try{
      const detail=await invokeCmd('todo_get',{id:t.id});
      const source=detail.messageChain.find(m=>!m.withdrawn);
      if(source)onMessage(source.id);else notify('当前范围内没有可定位的原话');
    }catch(e){notify(readableError(e));}
  };
  const switchTab=(b?:Bucket,d?:ReplyDirection)=>{if(bucket===b&&direction===d)return;choose(b);review(d);more(60);setMessages([]);wait(true);};
  return <section className="lib-page lb-tasks">
    <h1>待办清单</h1>
    <p>与桌面清单同步 · {direction?'核对后才会加入待办':bucket==='archived'?'已归档事项':'打开事项可编辑、延期或转派'}</p>
    <nav className="lb-tabs">
      <button aria-pressed={!direction&&!bucket} onClick={()=>switchTab()}>全部待办</button>
      {buckets.map(b=><button key={b} aria-pressed={!direction&&bucket===b} onClick={()=>switchTab(b)}>{BUCKET_LABEL[b]} {list?.counts[b]||''}</button>)}
      <button aria-pressed={direction==='mine'} onClick={()=>switchTab(undefined,'mine')}>等我回复</button>
      <button aria-pressed={direction==='followUp'} onClick={()=>switchTab(undefined,'followUp')}>等对方回复</button>
    </nav>
    {!direction&&<form className="lb-add" onSubmit={e=>{e.preventDefault();add();}}><Plus size={17}/><input placeholder="记一件事，按 Enter 添加" aria-label="待办标题" value={title} onChange={e=>edit(e.target.value)} maxLength={120}/><button disabled={saving||!title.trim()} className="lib-btn primary">添加</button></form>}
    {error&&<p className="lb-error" role="alert">{error}<button className="lb-link" onClick={changed}>重试</button></p>}
    {undo&&<div className="lb-undo">已完成「{undo.title}」<button className="lb-link" disabled={saving} onClick={()=>void act(async()=>{await invokeCmd('todo_undo',{id:undo.id});setUndo(undefined);})}><RotateCcw size={14}/>撤销</button></div>}
    {loading?<p role="status">正在读取…</p>:!count&&!error?<div className="lb-empty"><ListChecks size={32}/><h3>{direction?'当前没有需要核对的回复':'这里暂时没有待办'}</h3></div>:
     direction?messages.map(m=><article className="lb-task" key={m.id}>
       <button className="lb-task-title" onClick={()=>onMessage(m.id)}>{m.text}<small>{m.senderName} · {localStamp(m.sentAtLocal)}</small></button>
       <button className="lib-btn" onClick={()=>void act(async()=>{await invokeCmd('msg_ignore_reply',{id:m.id});notify('已忽略这条候选');})} disabled={saving}>忽略</button>
       <button className="lib-btn primary" onClick={()=>setAction(m.id)}><Check/>核对</button>
     </article>):list?.items.map(t=><article className="lb-task" key={t.id}>
       <button className="lb-icon" title={t.bucket==='archived'?'重新打开':'标为完成'} aria-label={t.bucket==='archived'?'重新打开':'标为完成'} disabled={saving} onClick={()=>toggle(t)}>{t.bucket==='archived'?<CircleCheck/>:<Circle/>}</button>
       <button className="lb-task-title" onClick={()=>void invokeCmd('island_show_panel',{todoId:t.id}).catch(e=>fail(readableError(e)))}>{t.title}
         <small>{[BUCKET_LABEL[t.bucket],t.groupName,t.dueAtLocal?localStamp(t.dueAtLocal,!t.dueHasClock)+' 截止':''].filter(Boolean).join(' · ')}{t.overdueMinutes!=null&&<em>已逾期</em>}</small></button>
       {t.sources.length>0&&<button className="lb-link" onClick={()=>void locate(t)}><LocateFixed size={14}/> 原话</button>}
       <button className="lb-icon" title="在桌面清单中打开" aria-label="在桌面清单中打开" onClick={()=>void invokeCmd('island_show_panel',{todoId:t.id}).catch(e=>fail(readableError(e)))}><ArrowUpRight/></button>
     </article>)}
    {!loading&&limit<count&&limit<500&&<button className="lb-more" onClick={()=>more(n=>Math.min(500,n+60))}>查看更多</button>}
    {action!=null&&<MessageActions id={action} direction={direction} close={()=>setAction(undefined)} changed={changed} notify={notify} locate={onMessage}/>}
  </section>;
}
