import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ImageDown, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { GroupView } from '../ipc/contract';
import { chatKind } from '../lib/conversations';
import { count, describe, duration, mean, pad } from './analyticsTools';
import type { AnalyticsQuery, AnalyticsReport } from './analyticsTypes';
import { paintPoster, papers, posterData, posterPng } from './analyticsPoster';
import { readableError } from './libraryModel';
import { ConversationAvatars } from './ConversationAvatars';
import './conversationDetails.css';

type Props = { group:GroupView; avatar?:string; revision:number; refresh:()=>void; close:()=>void; locate:(id:number)=>void; analyze:()=>void };
type View = '关系报告'|'共同旅程'|'聊天海报'|'会话头像';

export default function ConversationDetails({group,avatar,revision,refresh,close,locate,analyze}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab,select] = useState<View>('关系报告');
  const [query] = useState<AnalyticsQuery>(()=>({scope:chatKind(group),groupId:group.id,excluded:[]}));
  const [data,show] = useState<AnalyticsReport>();
  const [error,fail] = useState('');
  const [attempt,retry] = useState(0);
  const summary = useMemo(()=>data && describe(data),[data]);
  const room = query.scope==='group';
  const needsReport = tab!=='会话头像';
  useEffect(()=>{
    const modal = dialog.current!;
    modal.showModal();
    return ()=>modal.close();
  },[]);
  useEffect(()=>{
    if(!needsReport)return;
    let live=true;
    fail('');show(undefined);
    invokeCmd('analytics_report',{query},90_000).then(result=>{
      if(live)show(result);
    }).catch(e=>{if(live)fail(readableError(e));});
    return ()=>{live=false;};
  },[query,attempt,revision,needsReport]);

  return <dialog ref={dialog} className="lb-dialog lb-details" aria-label="会话详情" onCancel={close}>
    <div>
      <header>
        <div><small>{room?'群聊':'私聊'} · 本机全部日期</small><h2>{group.name}</h2></div>
        <button className="lb-icon" aria-label="关闭会话详情" onClick={close}><X/></button>
      </header>
      <nav className="lb-tabs">{(['关系报告','共同旅程','聊天海报','会话头像'] as const).map(t=>
        <button key={t} aria-pressed={tab===t} onClick={()=>select(t)}>{t}</button>)}</nav>
      {tab==='会话头像'?<ConversationAvatars group={group} avatar={avatar} refresh={refresh}/>:
        error?<p role="alert">{error} <button className="lb-link" onClick={()=>retry(a=>a+1)}>重试</button></p>
      : !summary || !data ? <p role="status">正在整理本机聊天记录…</p>
      : !summary.total ? <p>这个会话还没有可分析的消息。</p>
      : tab==='聊天海报' ? <ChatPoster data={data} query={query} name={group.name}/>
      : tab==='共同旅程' ? <Journey {...{summary,data,locate}}/>
      : <>
        <div className="cd-heading"><strong>{count(summary.total)}</strong> 条消息，分布在 {count(summary.activeDays)} 天</div>
        <small>{summary.days[0]} 至 {summary.days.at(-1)} · 最常在 {pad(summary.peakHour)} 时聊天</small>
        <dl className="cd-stats">
          <div><dt>我发出</dt><dd>{count(data.sent)} 条</dd></div>
          <div><dt>收到</dt><dd>{count(data.received)} 条</dd></div>
          {room ? <>
            <div><dt>发言成员</dt><dd>{count(data.memberTotal)} 人</dd></div>
            <div><dt>点名提到我</dt><dd>{count(data.mentions)} 次</dd></div>
          </> : <>
            <div><dt>我先开口</dt><dd>{count(data.openedMine)} 次</dd></div>
            <div><dt>对方先开口</dt><dd>{count(data.openedPeer)} 次</dd></div>
            <div><dt>我平均首次回复</dt><dd>{duration(mean(data.myWait))}</dd></div>
            <div><dt>对方平均首次回复</dt><dd>{duration(mean(data.peerWait))}</dd></div>
          </>}
        </dl>
        <small>{!room&&'私聊间隔超过 5 分钟另计一段，每段只计各自第一次回应。'}仅统计本机已读取且仍授权的消息。{data.unknown>0&&count(data.unknown)+' 条未识别方向，仅计入总量和时间。'}</small>
        <footer><button className="lb-link" onClick={analyze}>查看详细分析 <ArrowUpRight size={15}/></button></footer>
      </>}
    </div>
  </dialog>;
}

function Journey({summary,data,locate}:{summary:ReturnType<typeof describe>;data:AnalyticsReport;locate:Props['locate']}) {
  const {days,peakDay,streak} = summary;
  const start=days[0]!, last=days.at(-1)!;
  const [day,select] = useState(peakDay);
  const point=(date:string,title:string,tail=false)=>{
    const id=data.dayAnchors?.[date]?.[tail?1:0];
    return <button disabled={id===undefined} onClick={()=>id!==undefined&&locate(id)}>
      <time>{date}</time><b>{title}</b><ArrowUpRight size={15}/>
    </button>;
  };
  return <section className="cd-journey">
    {point(start,'本机最早的一条')}
    {streak.length>1&&point(streak.start,'连续聊天 '+count(streak.length)+' 天，直到 '+streak.end)}
    {point(peakDay,'最热闹的一天，共 '+count(data.days[peakDay]!)+' 条')}
    {point(last,'最近的一条',true)}
    <footer>
      <select aria-label="选择活跃日期" value={day} onChange={e=>select(e.target.value)}>
        {days.map(d=><option key={d} value={d}>{d} · {count(data.days[d]!)} 条</option>)}
      </select>
      <button className="lb-link" onClick={()=>locate(data.dayAnchors![day]![0])} disabled={!data.dayAnchors?.[day]}>查看当天原话</button>
    </footer>
  </section>;
}

function ChatPoster({data,query,name}:{data:AnalyticsReport;query:AnalyticsQuery;name:string}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [paper,change]=useState(0);
  const [named,reveal]=useState(false);
  const [busy,wait]=useState(false);
  const [error,fail]=useState('');
  const [status,note]=useState('');
  const title=named?name:query.scope==='group'?'群里的日子':'我们的对话';
  useEffect(()=>{
    fail('');note('');
    try{paintPoster(canvas.current!,posterData(data,'','',title),paper);}
    catch(e){fail(readableError(e));}
  },[data,paper,title]);
  const save=async()=>{
    if(!canvas.current||error||busy)return;
    wait(true);note('');
    try {
      const bytes=await posterPng(canvas.current);
      if(!canvas.current)return;
      const saved=await invokeCmd('analytics_save',{file:{query,signature:data.signature,format:'png',bytes:Array.from(bytes)}},600_000);
      note(saved?'已保存聊天海报':'已取消保存');
    } catch(e){note(readableError(e));}
    finally{wait(false);}
  };
  return <div className="cd-poster">
    <canvas ref={canvas} role="img" aria-label="聊天海报预览"/>
    <div>
      <h3>选择配色</h3>
      <div className="lb-tabs">{papers.map((p,i)=><button key={p.name} aria-pressed={paper===i} disabled={busy} onClick={()=>change(i)}>{p.name}</button>)}</div>
      <label><input type="checkbox" checked={named} disabled={busy} onChange={e=>reveal(e.target.checked)}/>显示会话名称</label>
      <small>底部按星期汇总消息量。{named?'海报会包含会话名称。':'海报不含原话和会话名称。'}</small>
      <button className="lib-btn primary" disabled={busy||!!error} onClick={()=>void save()}><ImageDown/>{busy?'正在保存…':'保存聊天海报'}</button>
      {error?<p role="alert">{error}</p>:status&&<small role="status">{status}</small>}
    </div>
  </div>;
}
