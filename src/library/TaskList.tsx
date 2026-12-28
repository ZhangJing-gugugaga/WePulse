import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ListChecks, LocateFixed, Plus, RotateCcw } from 'lucide-react';
import type { Bucket, MsgItem, ReplyDirection, TodoListResult, TodoItem } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { BUCKET_LABEL } from '../lib/labels';
import { localStamp, readableError } from './libraryModel';
import { useCompletion } from '../skins/useCompletion';
import { updateGlassRowRay } from '../skins/glassOptics';
import { clearRitualArchive, playReturnRitual } from '../skins/ritualMotion';
import { MessageActions } from './MessageActions';

interface Props { revision:number; onMessage:(id:number)=>void; notify:(s:string)=>void }
const buckets=Object.keys(BUCKET_LABEL) as Bucket[];
export function TaskList({revision,onMessage,notify}:Props){
  useLayoutEffect(()=>()=>clearRitualArchive(),[]);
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
  const [history,setHistory]=useState<TodoItem[]>([]);
  const undo=history[0];
  const undoButton=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if(!e.ctrlKey||e.shiftKey||e.altKey||e.repeat||e.isComposing||e.defaultPrevented||e.code!=='KeyZ')return;
      if((e.target instanceof HTMLElement&&(e.target.isContentEditable||e.target.closest('input,textarea,select')))||document.querySelector('dialog[open]'))return;
      if(!undoButton.current||undoButton.current.disabled)return;
      e.preventDefault();
      undoButton.current.click();
    };
    window.addEventListener('keydown',onKey);
    return ()=>window.removeEventListener('keydown',onKey);
  },[]);
  const [loading,wait]=useState(true);
  const [hoverUndo,pauseUndo]=useState(false);
  const returning=useRef<string|undefined>(undefined);
  const [retry,reset]=useState(0);
  const changed=()=>refresh(v=>v+1);
  useEffect(()=>{
    if(!undo||hoverUndo)return;
    const timer=window.setTimeout(()=>setHistory([]),6000);
    return ()=>window.clearTimeout(timer);
  },[undo,hoverUndo]);
  useLayoutEffect(()=>{
    const id=returning.current;
    if(!id||!list?.items.some(t=>t.id===id))return;
    returning.current=undefined;
    void playReturnRitual(id);
  },[list]);
  useEffect(()=>{
    let disposed=false;
    fail('');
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
    try{await fn();changed();}catch(e){reset(v=>v+1);fail(readableError(e));}finally{save(false);}
  };
  const add=()=>void act(async()=>{
    if(!title.trim())return;
    await invokeCmd('todo_create_manual',{title:title.trim()});edit('');choose(undefined);more(60);notify('已加入待办清单');
  });
  const toggle=(t:TodoItem)=>void act(async()=>{
    if(t.bucket==='archived'){await invokeCmd('todo_reopen',{id:t.id});setHistory(items=>items.filter(i=>i.id!==t.id));notify('待办已重新打开');}
    else {await invokeCmd('todo_complete',{id:t.id});pauseUndo(false);setHistory(items=>[t,...items.filter(i=>i.id!==t.id)].slice(0,3));}
  });
  const locate=async(t:TodoItem)=>{
    try{
      const detail=await invokeCmd('todo_get',{id:t.id});
      const source=detail.messageChain.find(m=>!m.withdrawn);
      if(source)onMessage(source.id);else notify('当前范围内没有可定位的原话');
    }catch(e){notify(readableError(e));}
  };
  const switchTab=(b?:Bucket,d?:ReplyDirection)=>{if(bucket===b&&direction===d)return;returning.current=undefined;choose(b);review(d);more(60);setMessages([]);wait(true);};
  return <section className="lib-page lb-tasks wp-panel-body">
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
    {undo&&<div className="lb-undo" role="status" onMouseEnter={()=>pauseUndo(true)} onMouseLeave={()=>pauseUndo(false)}><span>已完成「{undo.title}」{history.length>1&&' · 可撤销 '+history.length+' 项'}</span><button ref={undoButton} title="撤销完成  Ctrl + Z" className="lb-link" disabled={saving} onClick={()=>void act(async()=>{
      await invokeCmd('todo_undo',{id:undo.id});
      if(!direction&&(!bucket||bucket===undo.bucket))returning.current=undo.id;
      setHistory(items=>items.filter(t=>t.id!==undo.id));
    })}><RotateCcw size={14}/>撤销</button></div>}
    {loading?<p role="status">正在读取…</p>:!count&&!error?<div className="lb-empty"><ListChecks size={32}/><h3>{direction?'当前没有需要核对的回复':'这里暂时没有待办'}</h3></div>:
     direction?messages.map(m=><article className="lb-task" key={m.id}>
       <button className="lb-task-title" onClick={()=>onMessage(m.id)}>{m.text}<small>{m.senderName} · {localStamp(m.sentAtLocal)}</small></button>
       <button className="lib-btn" onClick={()=>void act(async()=>{await invokeCmd('msg_ignore_reply',{id:m.id});notify('已忽略这条候选');})} disabled={saving}>忽略</button>
       <button className="lib-btn primary" onClick={()=>setAction(m.id)}><Check/>核对</button>
     </article>):list?.items.map(t=><LibraryTask item={t} key={t.id+':'+retry} disabled={saving} complete={()=>toggle(t)}
       open={()=>void invokeCmd('island_show_panel',{todoId:t.id}).catch(e=>fail(readableError(e)))}
       locate={()=>void locate(t)} hint={()=>notify('按住圆圈直到动效完成，松开可取消')}/>)}
    {!loading&&limit<count&&limit<500&&<button className="lb-more" onClick={()=>more(n=>Math.min(500,n+60))}>查看更多</button>}
    {action!=null&&<MessageActions id={action} direction={direction} close={()=>setAction(undefined)} changed={changed} notify={notify} locate={onMessage}/>}
  </section>;
}

function LibraryTask({item:t,disabled,complete,open,locate,hint}:{
  item:TodoItem; disabled:boolean; complete:()=>void; open:()=>void; locate:()=>void; hint:()=>void;
}){
  const done=t.bucket==='archived';
  const gesture=useCompletion(done,complete,hint,t.id);
  const label=done?'重新打开':'标为完成';
  return <div className="wp-row-slot"><article className="lb-task wp-row" data-todo-id={t.id}
    onPointerMove={e=>{if(document.documentElement.dataset.skin==='glass')updateGlassRowRay(e.target,e.clientX);}}>
    <button className={'wp-check'+(done?' wp-check--on':'')} aria-label={label} title={!done&&gesture.method==='hold'?'按住圆圈完成':label}
      disabled={disabled} {...gesture.check} onClick={e=>{
        if(gesture.shouldIgnoreCheckClick(e))return;
        if(done||gesture.method!=='hold'||e.detail===0)gesture.finish();
      }}><span className="wp-check-box" aria-hidden="true"><Check size={13} strokeWidth={3}/></span></button>
    <button className="lb-task-title" ref={gesture.title} disabled={disabled} {...gesture.swipe}
      title={gesture.method==='swipe'&&!done?'横划完成，单击打开详情':'打开详情'} onClick={e=>{
        if(!gesture.suppress.current||!e.detail)open();
        gesture.suppress.current=false;
      }}>
      <span className="wp-row-title">{t.title}</span>
      <small className="wp-row-byline">{[BUCKET_LABEL[t.bucket],t.groupName,t.dueAtLocal?localStamp(t.dueAtLocal,!t.dueHasClock)+' 截止':''].filter(Boolean).join(' · ')}{t.overdueMinutes!=null&&<em>已逾期</em>}</small>
    </button>
    {t.sources.length>0&&<button className="lb-link" onClick={locate}><LocateFixed size={14}/> 原话</button>}
    <button className="lb-icon" title="在桌面清单中打开" aria-label="在桌面清单中打开" onClick={open}><ArrowUpRight/></button>
  </article></div>;
}
