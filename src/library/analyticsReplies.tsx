import { useState } from 'react';
import { ArrowUpRight, Download } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { ReplyDirection } from '../ipc/contract';
import { readableError } from './libraryModel';
import { count, csvText, stamp } from './analyticsTools';
import type { AnalyticsQuery, ReplyList } from './analyticsTypes';

interface Props {
  direction:ReplyDirection;
  list:ReplyList;
  signature:string;
  query:AnalyticsQuery;
  open:(id:number)=>void;
  locate:(id:number)=>void;
  changed:()=>void;
  notify:(message:string)=>void;
  keyword:string;
  search:(value:string)=>void;
}

export function ReplyReview({direction,list,signature,query,open,locate,changed,notify,keyword,search}:Props){
  const [pending,wait]=useState(false);
  const [limit,more]=useState(20);
  const [error,fail]=useState('');
  const mine=direction==='mine';
  const title=mine?'等我回复':'等对方回复';
  const term=keyword.trim().toLowerCase();
  const items=term?list.items.filter(r=>[r.name,r.sender,r.excerpt].some(v=>v.toLowerCase().includes(term))):list.items;
  const act=async(fn:()=>Promise<void>)=>{
    if(pending)return;
    wait(true);fail('');
    try{await fn();}catch(e){fail(readableError(e));}finally{wait(false);}
  };
  const save=(format:'csv'|'json')=>act(async()=>{
    const text=format==='csv'?csvText([['待核对方向','时间','会话','发言人','原话片段'],
      ...items.map(r=>[title,stamp(r.at),r.name,r.sender,r.excerpt])]):
      JSON.stringify({direction,from:query.from,to:query.to,totalInRange:list.total,
        limited:list.total>list.items.length,items},null,2);
    const bytes=Array.from(new TextEncoder().encode(text));
    const ok=await invokeCmd('analytics_save',{file:{query,signature,format,bytes}},600000);
    notify(ok?'已保存 '+count(items.length)+' 条回复候选':'已取消保存');
  });
  return <section className="an-block an-replies" aria-label="回复候选">
    <div className="an-row an-between">
      <h2>{title}<small>{count(items.length)} 条待核对</small></h2>
      <div className="an-row">
        <input type="search" placeholder="搜会话、发言人或片段" aria-label="搜索回复候选" value={keyword}
          onChange={e=>{search(e.target.value);more(20);}}/>
        {(['csv','json'] as const).map(format=><button key={format} className="lib-btn" disabled={!items.length||pending}
          onClick={()=>void save(format)}><Download size={14}/>导出 {format.toUpperCase()}</button>)}
      </div>
    </div>
    <small>按提问时间筛选，每个会话核对最近 2,000 条有效文字，含截止日后的回复。确认后加入「{mine?'待我处理':'需跟进'}」。</small>
    <small>导出当前筛选的会话名、发言人和原话片段。{list.total>list.items.length&&'此方向有 '+count(list.total)+' 条候选，仅展示和导出最近 500 条。'}</small>
    {error&&<p role="alert">{error}</p>}
    {!items.length&&<p className="an-blank">{term?'没有匹配的候选，请调整关键词。':'当前范围没有需要核对的回复。'}</p>}
    {items.slice(0,limit).map(r=><article key={r.id}>
      <button className="an-origin" title="定位聊天原话" onClick={()=>locate(r.id)}>
        <strong>{r.excerpt}</strong>
        <small>{r.name} · {mine?r.sender||'未署名':'我'} · {stamp(r.at)}<ArrowUpRight size={14}/></small>
      </button>
      <button className="lib-btn" disabled={pending} onClick={()=>void act(async()=>{
        await invokeCmd('msg_ignore_reply',{id:r.id});notify('已在足迹和清单中忽略这条候选');changed();
      })}>忽略</button>
      <button className="lib-btn primary" disabled={pending} onClick={()=>open(r.id)}>核对</button>
    </article>)}
    {items.length>limit&&<button className="lib-btn" onClick={()=>more(limit+40)}>继续查看 · 还有 {count(items.length-limit)} 条</button>}
  </section>;
}
