import { useEffect, useState, type ReactNode } from 'react';
import { DateField } from './DateField';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { AppError, GroupView, ReplyDirection } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { chatKind } from '../lib/conversations';
import { currentPeriod, type Period } from './analyticsTools';
import type { AnalyticsQuery, AnalyticsReport, Scope } from './analyticsTypes';
import { AnalyticsResults } from './analyticsResults';
import { ReplyReview } from './analyticsReplies';
import { MessageActions } from './MessageActions';
import './analytics.css';

interface Props {
  groups: GroupView[];
  initialGroup?: string;
  report: boolean;
  revision?: number;
  onMessage: (id:number) => void;
  notify: (message:string) => void;
}

const modes = { footprint:'联络足迹', private:'私聊', group:'群聊', work:'工作回顾' };
const ranges = { today:'今天', week:'本周', '7':'近 7 天', '30':'近 30 天', year:'今年', all:'全部日期', custom:'自定义' };

function Exclusions({ groups, excluded, change }: {
  groups: GroupView[];
  excluded: string[];
  change: (next:string[]) => void;
}) {
  const [keyword,setKeyword] = useState('');
  const [draft,setDraft] = useState(excluded);
  const filtered = groups.filter(g=>g.name.toLowerCase().includes(keyword.trim().toLowerCase()));
  return <section className="an-exclude">
    <div className="an-row">
      <strong>本次排除 {draft.length} 个会话</strong>
      <input type="search" aria-label="搜索要排除的会话" placeholder="搜索会话" value={keyword} onChange={e=>setKeyword(e.target.value)}/>
      <button className="lib-btn" onClick={()=>setDraft([])}>清空</button>
      <button className="lib-btn primary" onClick={()=>change(draft)}>应用排除</button>
    </div>
    <div className="an-choices">
      {filtered.map(g=><label key={g.id}>
        <input type="checkbox" checked={draft.includes(g.id)} onChange={e=>setDraft(e.target.checked ? [...draft,g.id] : draft.filter(id=>id!==g.id))}/>
        <span>{g.name}</span>
      </label>)}
      {!filtered.length && <small>没有匹配的会话</small>}
    </div>
    <small>排除仅影响当前页面的统计和导出。不会更改读取设置。</small>
  </section>;
}

export function Analytics(props:Props) {
  return <AnalysisPage key={JSON.stringify([props.report,props.initialGroup])} {...props}/>;
}

function AnalysisPage({groups,initialGroup,report,revision,onMessage,notify}:Props) {
  const allowed = groups.filter(g=>g.selected && !g.paused && g.policy!=='intelOnly' && g.policy!=='paused');
  const origin = allowed.find(g=>g.id===initialGroup);
  const [scope,setScope] = useState<Scope>(origin && !report ? chatKind(origin) : 'footprint');
  const [pair,setPair] = useState(!!origin && chatKind(origin)==='private');
  const [withGroups,setWithGroups] = useState(!!origin && chatKind(origin)==='group');
  const [groupId,setGroupId] = useState(initialGroup || '');
  const [period,setPeriod] = useState<Period>('30');
  const [from,setFrom] = useState(currentPeriod('30').from!);
  const [to,setTo] = useState(currentPeriod('30').to!);
  const thisYear = new Date().getFullYear();
  const [year,setYear] = useState(String(thisYear));
  const [excluded,setExcluded] = useState<string[]>([]);
  const [editing,setEditing] = useState(false);
  const [refresh,reload] = useState(0);
  const [direction,review] = useState<ReplyDirection>();
  const [replyKeyword,searchReplies] = useState('');
  const [action,open] = useState<number>();
  const changed=()=>reload(n=>n+1);
  const footprint=!report && scope==='footprint';
  const currentScope = report ? pair || !withGroups ? 'private' : 'footprint' : scope;
  const canIncludeGroups = report && !pair && !groupId && allowed.some(g=>chatKind(g)==='group');
  const contacts = allowed.filter(g=>(!report || !g.id.startsWith('gh_')) &&
    ((currentScope!=='group' && currentScope!=='private') || chatKind(g)===currentScope));
  const selected = contacts.find(g=>g.id===groupId);
  const activeExclusions = contacts.filter(g=>excluded.includes(g.id)).map(g=>g.id);
  const interval = report ? {from:year+'-01-01',to:year+'-12-31'} : period==='custom' ? {from,to} : currentPeriod(period);
  const query:AnalyticsQuery = {scope:currentScope, yearReview:report||undefined, groupId:groupId||undefined, ...interval, excluded:groupId?[]:activeExclusions};
  if(footprint && direction)query.repliesOnly=true;
  const blocked = !contacts.length && canIncludeGroups && !withGroups ? '还没有已授权的私聊。勾选「包含群聊」可查看群聊年报。'
    : !contacts.length ? '没有已授权的'+(currentScope==='private'?'私聊':currentScope==='group'?'群聊':'会话')+'。请在设置中勾选会话并完成读取。'
    : groupId && !selected ? '这个会话已不在可分析的范围，请重新选择。'
    : !groupId && report && pair ? '选一位朋友，查看你们这一年的联络。'
    : !report && period==='custom' && (!from || !to || from>to) ? '请选好起止日期，结束日期不能早于开始日期。' : '';
  const switchGroup = (id:string) => {setGroupId(id);setEditing(false);};
  // 授权或昵称变化时卸载原结果，包括尚在生成的视频。
  const snapshot = JSON.stringify([query,refresh,revision,contacts.map(g=>[g.id,g.name,g.myAliases])]);
  return <><div className="lib-page an-page">
    <div className="an-row an-head">
      <h1 className="lib-heading">{report?'年度报告':'聊天分析'}</h1>
      <div className="an-switch">
        {report ? [false,true].map(value=><button key={String(value)} aria-pressed={pair===value} onClick={()=>{
          if(pair!==value){setPair(value);switchGroup('');}
        }}>{value?'双人报告':'年度报告'}</button>)
          : (Object.keys(modes) as Scope[]).map(value=><button key={value} aria-pressed={scope===value} onClick={()=>{
            if(scope!==value){setScope(value);switchGroup('');}
          }}>{modes[value]}</button>)}
      </div>
    </div>
    <div className="an-row an-controls">
      {report ? <select aria-label="年份" value={year} onChange={e=>setYear(e.target.value)}>
        {Array.from({length:thisYear-2010},(_,i)=><option key={i} value={thisYear-i}>{thisYear-i} 年</option>)}
      </select> : <>
        <select aria-label="分析时间" value={period} onChange={e=>setPeriod(e.target.value as Period)}>
          {(['today','week','7','30','year','all','custom'] as Period[]).map(v=><option key={v} value={v}>{ranges[v]}</option>)}
        </select>
        {period==='custom' && <>
          <DateField label="开始日期" value={from} change={setFrom}/>
          <span>至</span>
          <DateField label="结束日期" value={to} change={setTo}/>
        </>}
      </>}
      <select aria-label={report&&pair?'选择朋友':'选择会话'} value={groupId} onChange={e=>switchGroup(e.target.value)}>
        <option value="">{report&&pair?'选择朋友':currentScope==='private'?'全部私聊':currentScope==='group'?'全部群聊':'全部会话'}</option>
        {contacts.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
      </select>
      {canIncludeGroups&&<label>
        <input type="checkbox" checked={withGroups} onChange={e=>{
          setWithGroups(e.target.checked);
          setEditing(false);
        }}/>包含群聊
      </label>}
      {!groupId && !(report && pair) && !!contacts.length &&
        <button className="lib-btn" aria-expanded={editing} onClick={()=>setEditing(!editing)}>
          <SlidersHorizontal size={14}/>{editing?'取消编辑':activeExclusions.length?'已排除 '+activeExclusions.length:'排除会话'}
        </button>}
      <button className="lib-btn" disabled={!!blocked} onClick={changed}><RefreshCw size={14}/>重新分析</button>
    </div>
    {editing && <Exclusions groups={contacts} excluded={activeExclusions} change={ids=>{
      setExcluded([...excluded.filter(id=>!contacts.some(g=>g.id===id)),...ids]);setEditing(false);
    }}/>}
    {footprint&&<nav className="an-row an-filters" aria-label="联络足迹视图">
      {([['概览',undefined],['等我回复','mine'],['等对方回复','followUp']] as const).map(([label,value])=>
        <button key={label} aria-pressed={direction===value} onClick={()=>{
          if(direction!==value){searchReplies('');review(value);}
        }}>{label}</button>)}
    </nav>}
    {blocked ? <p className="an-empty">{blocked}</p> :
      <AnalysisLoader key={snapshot} query={query}>{data=>{
        if(query.repliesOnly && direction)return data.replies
          ? <ReplyReview key={direction} query={query} signature={data.signature} direction={direction}
              keyword={replyKeyword} search={searchReplies} list={data.replies[direction]} open={open}
              changed={changed} notify={notify} locate={onMessage}/>
          : <p role="alert">无法读取候选，请重新分析。</p>;
        if(!data.sent && !data.received && !data.unknown && !data.tasks.done && !data.tasks.active)
          return <p className="an-empty">所选范围暂无可分析的本机记录。请尝试其他日期或会话。</p>;
        return <AnalyticsResults data={data} query={query} year={report?year:''} pair={report && pair} onMessage={onMessage}/>;
      }}</AnalysisLoader>}
  </div>
  {action!=null && direction && <MessageActions id={action} direction={direction} close={()=>open(undefined)}
    notify={notify} changed={changed} locate={onMessage}/>}</>;
}

function AnalysisLoader({query,children}:{query:AnalyticsQuery;children:(data:AnalyticsReport)=>ReactNode}) {
  // 父组件以完整的查询和权限快照为 key，控制同一请求的生命周期。
  const [request] = useState(query);
  const [data,setData] = useState<AnalyticsReport>();
  const [error,setError] = useState('');
  useEffect(()=>{
    let live=true;
    invokeCmd('analytics_report',{query:request},90_000)
      .then(value=>{if(live)setData(value);})
      .catch((e:AppError)=>{if(live)setError(e.userMessage);});
    return ()=>{live=false;};
  },[request]);
  if(error) return <p role="alert" className="an-empty">{error}</p>;
  if(!data) return <p role="status" className="an-empty">正在整理本机记录…</p>;
  return children(data);
}
