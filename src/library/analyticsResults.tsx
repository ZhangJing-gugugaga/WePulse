import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Download, ImageDown, Video } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import { activity, count, describe, duration, exportText, mean, pad, stamp, timelineFilter, type Filter } from './analyticsTools';
import { paintPoster, papers, posterData, posterPng, posterVideo, videoType } from './analyticsPoster';
import type { AnalyticsFormat, AnalyticsQuery, AnalyticsReport, ContactStat, TimelineItem } from './analyticsTypes';

type Jump = (id:number) => void;
type Summary = ReturnType<typeof describe>;
type DataProps = {data:AnalyticsReport; summary:Summary; onMessage:Jump};
type Props = Omit<DataProps,'summary'> & {query:AnalyticsQuery;year:string;pair:boolean};

const modes = {date:'趋势', hour:'时段', week:'星期'};
function Rhythm({data,query,summary}:Pick<Props,'data'|'query'> & {summary:Summary}) {
  const [mode,setMode] = useState<keyof typeof modes>('date');
  const [focus,setFocus] = useState<number>();
  const trend = useMemo(()=>activity(data.days,query.from,query.to),[data,query]);
  const { labels,values } = mode==='date' ? trend : mode==='hour' ?
    {labels:data.hours.map((_,i)=>pad(i)+':00'),values:data.hours}
    : {labels:Array.from('一二三四五六日',v=>'周'+v),values:data.weekdays};
  const peak = Math.max(...values,1);
  const active = focus ?? Math.max(0,values.indexOf(peak));
  const label = labels[active];
  return <section className="an-rhythm">
    <div className="an-row an-between">
      <h2>聊天节奏</h2>
      <div className="an-switch">
        {(Object.keys(modes) as (keyof typeof modes)[]).map(key=>
          <button key={key} aria-pressed={mode===key} onClick={()=>{setMode(key);setFocus(undefined);}}>{modes[key]}</button>)}
      </div>
    </div>
    <div className="an-row an-between an-caption">
      <span>{focus===undefined?'最高 · ':''}{label}　<b>{count(values[active]??0)} 条</b></span>
      <span>{mode==='date'?'按'+trend.unit+'统计':mode==='hour'?'本地时间':'周一至周日'}</span>
    </div>
    <div className="an-plot" role="group" aria-label="消息量" onMouseLeave={()=>setFocus(undefined)}>
      {values.map((value,i)=><button key={labels[i]} aria-label={labels[i]+'，'+count(value)+' 条'}
        onMouseEnter={()=>setFocus(i)} onFocus={()=>setFocus(i)} onBlur={()=>setFocus(undefined)} onClick={()=>setFocus(i)}
        data-active={active===i} data-empty={!value}>
        <span style={{height:Math.max(3,value/peak*100)+'%'}}/>
      </button>)}
    </div>
    <div className="an-row an-between an-caption"><span>{labels[0]}</span>
      {summary.activeDays>1 && <span>最长连续 {summary.longest} 天</span>}
      {labels.length>1 && <span>{labels.at(-1)}</span>}
    </div>
  </section>;
}

function Conversations({data,summary,onMessage}:DataProps) {
  const [view,setView] = useState<'all'|'in'|'out'|'members'>('all');
  const [term,setTerm] = useState('');
  const [limit,setLimit] = useState(10);
  const [order,setOrder] = useState('count');
  const match = (p:{name:string})=>p.name.toLowerCase().includes(term.trim().toLowerCase());
  const members = view==='members' ? data.members.filter(match) : [];
  const people = (view==='members' ? [] : view==='all' ? data.people :
    view==='in' ? summary.awaiting : summary.waiting).filter(match);
  if(order==='recent')people.sort((a,b)=>b.lastAt-a.lastAt || b.lastId-a.lastId);
  else if(order==='sent')people.sort((a,b)=>b.sent-a.sent);
  else if(order==='received')people.sort((a,b)=>b.received-a.received);
  else people.sort((a,b)=>b.sent+b.received-a.sent-a.received);
  const total = people.length + members.length;
  const options = [
    ['all','会话 '+count(data.people.length)],
    ...(summary.privateChats.length ? [['in','只收到 '+count(summary.awaiting.length)],['out','只发出 '+count(summary.waiting.length)]]:[]),
    ...(data.memberTotal ? [['members','群成员 '+count(data.memberTotal)]]:[]),
  ] as const;
  return <section className="an-block">
    <div className="an-row an-between">
      <h2>联系排行</h2>
      <div className="an-row">
        <input type="search" placeholder="按名称查找" aria-label="搜索会话或成员" value={term} onChange={e=>{setTerm(e.target.value);setLimit(10);}}/>
        {view!=='members' && <select aria-label="排行顺序" value={order} onChange={e=>setOrder(e.target.value)}>
          <option value="count">消息最多</option><option value="recent">最近联系</option>
          <option value="sent">发出最多</option><option value="received">收到最多</option>
        </select>}
      </div>
    </div>
    <div className="an-row an-filters">
      {options.map(([id,title])=><button key={id} aria-pressed={view===id} onClick={()=>{setView(id as typeof view);setLimit(10);}}>{title}</button>)}
    </div>
    <small>{view==='members'?'按发言者账号合并跨群记录，最多展示前 500 名。'
      :summary.privateChats.length?'只收到、只发出按整个时段的私聊统计，点击一行可看最近一条原话。':'点击一行查看该群最近一条原话。'}</small>
    {members.slice(0,limit).map((m,i)=><button className="an-person" key={m.lastId} onClick={()=>onMessage(m.lastId)}>
      <small>{pad(i+1)}</small><strong>{m.name}</strong><b>{count(m.count)} 条</b><ArrowUpRight size={15}/>
    </button>)}
    {people.slice(0,limit).map((p,i)=><Contact key={p.groupId} item={p} index={i+1} onMessage={onMessage}/>)}
    {!total && <p className="an-blank">没有符合条件的记录</p>}
    {total>limit && <button className="lib-btn" onClick={()=>setLimit(limit+30)}>再看 {Math.min(30,total-limit)} 项</button>}
  </section>;
}

function Contact({item:p,index,onMessage}:{item:ContactStat;index:number;onMessage:Jump}) {
  return <button className="an-person" onClick={()=>onMessage(p.lastId)} title="查看最近原话">
    <small>{pad(index)}</small>
    <span className="an-person-name">
      <strong>{p.name}</strong>
      <small>{stamp(p.lastAt)} · {p.isGroup?'群聊 · 点名 '+p.mentions+' 次':'我先开口 '+p.openedMine+' 次 · 对方 '+p.openedPeer+' 次'}</small>
    </span>
    <span className="an-volume">
      <b>{count(p.sent+p.received)} 条</b>
      <small>发 {count(p.sent)} · 收 {count(p.received)}</small>
    </span>
    <ArrowUpRight size={15}/>
  </button>;
}

const filters:Record<Filter,string> = {
  all:'全部',session:'所有私聊段',unanswered:'只收到的段',outgoing:'只发出的段',mention:'全部点名',direct:'@我',broadcast:'@所有人',
};

function Timeline({data,summary,onMessage,save,disabled}:DataProps & {save:(items:TimelineItem[])=>void;disabled:boolean}) {
  const [filter,setFilter] = useState<Filter>('all');
  const [keyword,setKeyword] = useState('');
  const [limit,setLimit] = useState(20);
  const items = useMemo(()=>timelineFilter(data.timeline,filter,keyword),[data,filter,keyword]);
  const applicable:Filter[] = ['all'];
  if(summary.sessions) {
    if(summary.mentions)applicable.push('session');
    applicable.push('unanswered','outgoing');
  }
  if(summary.mentions) {
    if(summary.sessions)applicable.push('mention');
    applicable.push('direct','broadcast');
  }
  const limited = data.timeline.length<summary.sessions+summary.mentions;
  return <section className="an-block">
    <div className="an-row an-between">
      <h2>联络时间线 <small>{count(items.length)} 项</small></h2>
      <div className="an-row">
        <input type="search" placeholder="搜人名、群名或片段" aria-label="搜索时间线" value={keyword} onChange={e=>{setKeyword(e.target.value);setLimit(20);}}/>
        <button className="lib-btn" disabled={disabled||!items.length} onClick={()=>save(items)}><Download size={14}/>明细 CSV</button>
      </div>
    </div>
    <div className="an-row an-filters">
      {applicable.map(key=><button key={key} aria-pressed={key===filter} onClick={()=>{setFilter(key);setLimit(20);}}>{filters[key]}</button>)}
    </div>
    <small>{summary.sessions>0 && '同一人连续两条消息间隔超过 5 分钟，另起一段。单向只看该段，不判断是否需要回复。'}
      {limited && '明细仅含最近 2,000 段私聊、1,000 条点名。'}明细导出含当前筛选的姓名和消息片段。</small>
    {items.slice(0,limit).map((r,i)=>{
      const first = !i || stamp(items[i-1]!.at).slice(0,10)!==stamp(r.at).slice(0,10);
      const time = stamp(r.at);
      const kind = r.kind==='mentionAll'?'@所有人':r.kind==='mention'?'@我':!r.received?'只发出':!r.sent?'只收到':r.mine?'我先开口':'对方先开口';
      return <div key={r.id}>
        {first && <h3 className="an-day">{time.slice(0,10)}</h3>}
        <button className="an-event" onClick={()=>onMessage(r.id)} title="查看原话">
          <time>{time.slice(11)}</time>
          <span>
            <span className="an-row"><strong>{r.name}</strong><em>{kind}</em></span>
            <span className="an-excerpt">{r.sender}　{r.excerpt}</span>
            {r.kind==='session' && <small>发 {r.sent} · 收 {r.received}
              {r.end>r.at && ' · 持续 '+duration(r.end-r.at)}
              {r.myWait!==null && ' · 我首次回复 '+duration(r.myWait)}
              {r.peerWait!==null && ' · 对方首次回复 '+duration(r.peerWait)}</small>}
          </span>
          <ArrowUpRight size={15}/>
        </button>
      </div>;
    })}
    {!items.length && <p className="an-blank">没有匹配的开场或点名记录</p>}
    {items.length>limit && <button className="lib-btn" onClick={()=>setLimit(limit+50)}>继续查看 · 还有 {count(items.length-limit)} 项</button>}
  </section>;
}

function YearInChats({data,pair,onMessage}:Pick<Props,'data'|'pair'|'onMessage'>) {
  const review=data.annual;
  if(!review?.months.length)return null;
  return <section className="an-block an-year-chats">
    <h2>{pair?'每月聊天':'每月聊得最多的朋友'}</h2>
    <small>按可辨别收发方向的私聊统计。选择月份，回看当月与这位朋友的第一条有效消息。</small>
    <div className="an-month-list">
      {review.months.map(m=><button key={m.month} onClick={()=>onMessage(m.firstId)}
        aria-label={m.month+' 月与'+m.name+'的第一条私聊'} title={m.name+' · '+count(m.messages)+' 条'}>
        <time>{m.month} 月</time>
        <strong>{m.name}</strong>
        <span>{count(m.messages)} 条</span>
        <ArrowUpRight size={14}/>
      </button>)}
    </div>
    {review.posts>0&&<>
      <h2>朋友圈互动 <small>本机档案</small></h2>
      <Figures items={[['动态',review.posts],['收到的赞',review.likes],['收到的评论',review.comments]]}/>
      <small>仅统计能按账号匹配到本年私聊好友的动态。点赞和评论来自所有人，按动态发布日归入本年。</small>
    </>}
  </section>;
}

function Highlights({data,summary,onMessage}:DataProps) {
  const { first,last,peakDay,activeDays } = summary;
  return <div className="an-highlights">
    <h2>这一年的几个瞬间</h2>
    {first && <button onClick={()=>onMessage(first.firstId)}>
      <small>{stamp(first.firstAt)} · 年内第一条</small><strong>{first.name} <ArrowUpRight size={15}/></strong>
    </button>}
    <div><small>最热闹的一天</small><strong>{peakDay}　{count(data.days[peakDay]??0)} 条</strong></div>
    <div><small>有消息的日子</small><strong>{activeDays} 天，最长连续 {summary.longest} 天</strong></div>
    {last && <button onClick={()=>onMessage(last.lastId)}>
      <small>{stamp(last.lastAt)} · 年内最近一条</small><strong>{last.name} <ArrowUpRight size={15}/></strong>
    </button>}
  </div>;
}

function Figures({items}:{items:[string,string|number][]}) {
  return <dl className="an-figures">{items.map(([name,value])=><div key={name}><dt>{name}</dt>
    <dd>{typeof value==='number'?count(value):value}</dd></div>)}</dl>;
}

export function AnalyticsResults({data,query,year,pair,onMessage}:Props) {
  const summary = useMemo(()=>describe(data),[data]);
  const [paper,setPaper] = useState(0);
  const [reveal,setReveal] = useState(false);
  const [saving,setSaving] = useState<AnalyticsFormat>();
  const [progress,setProgress] = useState(0);
  const [notice,setNotice] = useState('');
  const [lastFormat,setLastFormat] = useState<AnalyticsFormat>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const cancel = useRef<AbortController | null>(null);
  const poster = useMemo(()=>year ? posterData(data,year,pair?(reveal?data.people[0]?.name || '你':'你'):'') : null,[year,data,pair,reveal]);
  useEffect(()=>{
    if(!poster || !canvas.current)return;
    try {paintPoster(canvas.current,poster,paper);}
    catch {setNotice('图片预览生成失败，请检查图形支持。');}
  },[poster,paper]);
  useEffect(()=>()=>cancel.current?.abort(),[]);
  async function save(format:AnalyticsFormat,detail?:TimelineItem[]) {
    if (saving) return;
    const controller = new AbortController();
    cancel.current = controller;
    setLastFormat(format);setSaving(format);setNotice('');setProgress(0);
    try {
      let bytes:Uint8Array;
      if(format==='webm' && poster) bytes = await posterVideo(poster,paper,controller.signal,setProgress);
      else if(format==='png' && canvas.current) bytes = await posterPng(canvas.current);
      else bytes = new TextEncoder().encode(exportText(query,data,detail??data.timeline,format==='json',!!detail));
      if(controller.signal.aborted)return;
      if(bytes.length>24*1024*1024)throw new Error('文件超过 24 MiB，请缩小范围。');
      const ok = await invokeCmd('analytics_save',{file:{query,signature:data.signature,format,bytes:Array.from(bytes)}},600_000);
      setNotice(ok?format.toUpperCase()+' 已保存':'已取消保存');
    } catch(e) {
      const err = e as {userMessage?:string;message?:string};
      setNotice(controller.signal.aborted?'已取消生成':err.userMessage||err.message||'保存失败，请重试。');
    } finally {
      cancel.current=null;
      setSaving(undefined);
    }
  }
  const props = {data,summary,onMessage};
  const hasGroup = data.people.some(p=>p.isGroup);
  const {total,activeDays,peakHour,night,sessions,mentions,replyRate} = summary;
  const tasks = data.tasks;
  const showOnPoster = lastFormat!=='json' && lastFormat!=='csv';
  const state = (saving||notice) && <div className="an-row an-status" role="status">
    {saving==='webm' && progress<100 ? <>
      正在生成静音视频 · {progress}%　请保持窗口可见
      <button className="lib-btn" onClick={()=>cancel.current?.abort()}>取消生成</button>
    </> : saving ? '请选择保存位置…' : notice}
  </div>;
  return <>
    {poster && <section className="an-report">
      <canvas ref={canvas} role="img" aria-label={year+' 年 · '+(pair?'双人':'年度')+'报告海报，'+count(total)+' 条消息'}/>
      <div>
        <Highlights {...props}/>
        <div className="an-row an-filters">
          {papers.map((p,i)=><button key={p.name} aria-pressed={paper===i} disabled={!!saving} onClick={()=>setPaper(i)}>{p.name}</button>)}
          {pair && <label><input type="checkbox" disabled={!!saving} checked={reveal} onChange={e=>setReveal(e.target.checked)}/>显示对方名称</label>}
        </div>
        <div className="an-row">
          <button disabled={!!saving} className="lib-btn primary" onClick={()=>save('png')}><ImageDown size={15}/>保存图片</button>
          <button disabled={!!saving||!videoType} className="lib-btn" onClick={()=>save('webm')}><Video size={15}/>保存静音视频</button>
        </div>
        <small>海报和视频不含原话。{videoType?'视频长约 9 秒，格式为 WebM。':'当前环境不支持 WebM 编码。'}</small>
        {showOnPoster && state}
      </div>
    </section>}
    {query.scope==='work' && <section className="an-block">
      <h2>这段时间新建的待办</h2>
      <Figures items={[['已完成',tasks.done],['进行中',tasks.active],['其中需跟进',tasks.followUp],
        ['完成率',tasks.done+tasks.active?Math.round(tasks.done*100/(tasks.done+tasks.active))+'%':'暂无']]}/>
      <small>按所选会话和创建时间统计，跳过已合并、关闭、拒绝及归档的事项。</small>
    </section>}
    <section className="an-lead">
      <div>
        <div className="an-total"><strong>{count(total)}</strong> 条消息</div>
        <Figures items={[['发出',data.sent],['收到',data.received],['活跃天数',activeDays],['会话数',data.people.length]]}/>
        {total>0 && <small>最活跃在 {pad(peakHour)} 时 · 凌晨 0 至 6 时共 {count(night)} 条</small>}
      </div>
      {total>0 && <Rhythm data={data} query={query} summary={summary}/>}
    </section>
    <small>仅统计本机已读取且仍授权的会话，略过系统消息、拍一拍和已撤回记录。
      {!!data.unknown && count(data.unknown)+' 条无法判断方向，仅计入总量、时间和类型。'}
      {!!data.invalidTime && count(data.invalidTime)+' 条时间无效，已略过。'}</small>
    {year&&<YearInChats data={data} pair={pair} onMessage={onMessage}/>}
    {!!sessions && <section className="an-block">
      <h2>私聊互动 <small>{count(sessions)} 段 · {count(summary.privateChats.length)} 人</small></h2>
      <Figures items={[['我先开口',data.openedMine],['对方先开口',data.openedPeer],
        ['我平均首次回复',duration(mean(data.myWait))],['对方平均首次回复',duration(mean(data.peerWait))]]}/>
      <small>{replyRate===null?'这个时段只有我发出了私聊消息。':'给我发过消息的联系人中，'+replyRate+'% 与我有双向交流。'}每段从一方首次发言算到另一方首条回应，双方各计一次。我的样本 {count(data.myWait.count)} 段，对方 {count(data.peerWait.count)} 段。</small>
    </section>}
    {hasGroup && <section className="an-block">
      <h2>群聊互动</h2>
      <Figures items={[['发言成员',data.memberTotal],['群聊数',data.people.length-summary.privateChats.length],
        ['@我',data.mentions],['@所有人',data.mentionAll]]}/>
      <small>点名按消息正文中的本人昵称和全体成员标记识别，已排除本人发言及附带的引用。</small>
    </section>}
    {(!!sessions||hasGroup) && <Conversations {...props}/>}
    {!!total && <section className="an-block">
      <h2>消息类型</h2>
      <div className="an-row an-types">
        {Object.entries(data.types).sort((a,b)=>b[1]-a[1]).map(([name,n])=>
          <span key={name}>{name} <b>{count(n)}</b> <small>{(100*n/total).toFixed(1)}%</small></span>)}
      </div>
      {!!data.phrases.length && <>
        <h2>重复出现的短句</h2>
        <div className="an-row an-phrases">{data.phrases.map(p=><button key={p.id} onClick={()=>onMessage(p.id)}>
          {p.text} <small>× {count(p.count)}</small>
        </button>)}</div>
        {data.phraseTruncated && <small>短句种类较多，仅统计最先出现的 8,192 种。</small>}
      </>}
    </section>}
    {(!!sessions || !!mentions) && <Timeline {...props} save={items=>save('csv',items)} disabled={!!saving}/>}
    <section className="an-block">
      <div className="an-row">
        <h2>导出分析</h2>
        <button className="lib-btn" disabled={!!saving} onClick={()=>save('csv')}><Download size={14}/>汇总 CSV</button>
        <button className="lib-btn" disabled={!!saving} onClick={()=>save('json')}><Download size={14}/>完整 JSON</button>
      </div>
      <small>汇总含会话名称、群成员和常用短句。{data.annual&&'年报另含每月私聊与匹配的朋友圈互动统计。'}JSON 另含本次分析的时间线明细与本机记录标识，忽略页面内搜索。</small>
      {!showOnPoster && state}
    </section>
  </>;
}
