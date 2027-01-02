import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DateField } from './DateField';
import { CalendarClock, Download, FolderOpen, Play, Search, Trash2, X } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { GroupView } from '../ipc/contract';
import { chatKind, filterChats, type ChatFilter } from '../lib/conversations';
import { toIsoLocal } from '../lib/format';
import { readableError } from './libraryModel';
import {
  attachmentNames, canExportAvatars, canPackMedia, categories, columns, defaultMediaTypes, effectiveOptions, eligibleGroups, formats, includedAttachments, initialOptions, periods,
  type ExportRequest, type ExportStatus, type Options, type Report, type Stats,
} from './exportApi';
import { Archive } from './Archive';
import { Directory, type OpenRecord } from './Directory';
import './export.css';

const tabs = {edit:'聊天记录',tables:'通讯录与其他资料',archive:'朋友圈与档案',history:'导出记录',plans:'定时导出'} as const;
const ranges = {all:'全部时间','7':'最近 7 天','30':'最近 30 天','365':'最近一年',custom:'自定义日期'};
const count=(v:number)=>v.toLocaleString('zh-CN');
const time=(iso:string|number)=>new Date(iso).toLocaleString('zh-CN',{hour12:false});
const toggle=<T,>(values:T[],v:T)=>values.includes(v)?values.filter(x=>x!==v):[...values,v];
const empty:ExportStatus={folder:null,running:null,history:[],schedules:[]};

async function command(request:ExportRequest) {
  return await invokeCmd('library_export',{request},request.action==='pickFolder'?600000:60000);
}

function ConversationPicker({groups,selected,change,stats,loading}:{
  groups:GroupView[]; selected:string[]; change:(ids:string[])=>void; stats:Stats; loading:boolean;
}) {
  const [filter,setFilter]=useState<ChatFilter>('all');
  const [query,setQuery]=useState('');
  const [page,setPage]=useState(0);
  const filtered=useMemo(()=>filterChats(groups,filter,query),[groups,filter,query]);
  const pages=Math.ceil(filtered.length/50);
  const offset=Math.min(page,Math.max(0,pages-1))*50;
  const chosen=new Set(selected);
  const selectedCount=filtered.filter(g=>chosen.has(g.id)).length;
  const all=selectedCount===filtered.length;
  function toggleFiltered() {
    const next=new Set(selected);
    for(const g of filtered){if(all) next.delete(g.id);else next.add(g.id);}
    change([...next]);
  }
  return <section className="ex-pick" aria-label="选择导出会话">
    <div className="ex-line">
      <h3>选择会话</h3>
      <span className="ex-muted">已选 {selected.length} / {groups.length}</span>
      {selected.length>0&&<button className="ex-link" onClick={()=>change([])}>清空</button>}
    </div>
    <div className="ex-line ex-tools">
      <label className="ex-search"><Search size={16}/><input type="search" aria-label="搜索会话" placeholder="搜索会话"
        value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>
      <select aria-label="会话类型" value={filter} onChange={e=>{setFilter(e.target.value as ChatFilter);setPage(0);}}>
        <option value="all">全部会话</option><option value="group">群聊</option><option value="private">私聊</option>
      </select>
    </div>
    <div className="ex-line ex-table-head">
      <label><input type="checkbox" disabled={!filtered.length} checked={all&&filtered.length>0}
        ref={node=>{if(node)node.indeterminate=!all&&selectedCount>0;}} onChange={toggleFiltered}/>
        全选当前结果（{count(filtered.length)}）</label>
      <small>{loading?'统计中…':'所选范围内的消息'}</small>
    </div>
    <div className="ex-list">
      {filtered.slice(offset,offset+50).map(group=>{
        const stat=stats[group.id];
        const breakdown=Object.entries(stat?.categories??{}).map(([k,n])=>categories[Number(k)]+' '+count(n)).join(' · ');
        return <label key={group.id} className="ex-person" data-selected={chosen.has(group.id)}>
          <input type="checkbox" checked={chosen.has(group.id)} onChange={()=>change(toggle(selected,group.id))}/>
          <span className="ex-person-text">
            <strong>{group.name}</strong>
            <small title={breakdown}>{chatKind(group)==='group'?'群聊':'私聊'}{breakdown?' · '+breakdown:''}</small>
          </span>
          <b>{!stat&&loading?'…':count(stat?.total??0)}</b>
        </label>;
      })}
      {filtered.length===0&&<p className="ex-muted">{groups.length?'未找到匹配会话，请更换关键词。':'请先在「设置 → 微信与群聊」勾选会话并完成读取。'}</p>}
    </div>
    {pages>1&&<div className="ex-line ex-pager">
      <button className="lib-btn" disabled={offset===0} onClick={()=>setPage(offset/50-1)}>上一页</button>
      <span>{offset/50+1} / {pages}</span>
      <button className="lib-btn" disabled={offset+50>=filtered.length} onClick={()=>setPage(offset/50+1)}>下一页</button>
    </div>}
    <p className="ex-muted">只导出本机已读取、当前仍获授权的消息。已撤回内容和引用中的撤回原话会自动排除。</p>
  </section>;
}

function HistoryItem({report:r,open}:{report:Report;open:()=>void}) {
  const unchanged=!r.canceled&&!r.errors.length&&r.total>0&&r.unchanged===r.total;
  const result=r.canceled?'已取消':r.errors.length?(r.written?'部分完成':'未完成'):unchanged?'无更新':'已完成';
  return <article className="ex-entry">
    <div className="ex-line">
      <strong>{r.subject&&r.subject+' · '}{formats[r.format]?.[0]??r.format.toUpperCase()} · {result}</strong>
      <span className="ex-muted">{r.scheduled?'定时任务':'手动导出'} · {time(r.at)}</span>
      {r.written+r.unchanged>0&&!USE_MOCK&&<button className="lib-btn" onClick={open}><FolderOpen size={15}/>打开目录</button>}
    </div>
    {unchanged?<p>{count(r.unchanged)} 个会话均无变化，已保留上次导出的文件。</p>:
      <p>{r.subject&&!r.document?<>写入 {r.written} / {r.total} 个会话 · {count(r.rows)} 条消息</>:<>{count(r.rows)} 条记录</>}{r.attachments!=null&&' · '+count(r.attachments)+' 件媒体'}{r.unchanged>0?' · '+r.unchanged+' 个无变化':''}</p>}
    {r.attachments===0&&r.written>0&&<small>所选记录没有已匹配的本机媒体，ZIP 仅包含聊天文档。</small>}
    {r.document&&<div><small>{r.document}</small></div>}
    <small>{r.folder}</small>
    {r.files.length>0&&<details><summary>导出文件{r.written>r.files.length?'（前 100 个）':''}</summary>
      {r.files.map(f=><div key={f}>{f}</div>)}</details>}
    {r.errors.map((error,index)=><p className="ex-error" key={index}>{error}</p>)}
  </article>;
}

export function ExportCenter({onMediaChanged,groups,initialGroup,revision,notify,locate,openRecord}:{onMediaChanged:()=>void;groups:GroupView[];initialGroup?:string;revision:number;notify:(s:string)=>void;locate:(group:string,id?:number)=>void;openRecord:OpenRecord}) {
  const available=useMemo(()=>eligibleGroups(groups),[groups]);
  const [tab,setTab]=useState<keyof typeof tabs>('edit');
  const page=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    if(page.current)page.current.scrollTop=0;
  },[tab]);
  const [draft,setDraft]=useState<Options>(()=>initialOptions(initialGroup));
  const [range,setRange]=useState('all');
  const [typeMode,setTypeMode]=useState('all');
  const [scheduled,setScheduled]=useState(false);
  const [first,setFirst]=useState(()=>toIsoLocal(new Date(Date.now()+3600000)).slice(0,16));
  const [hours,setHours]=useState(24);
  const [status,setStatus]=useState<ExportStatus>(empty);
  const [stats,setStats]=useState<Stats>({});
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [statError,setStatError]=useState('');
  const [remove,setRemove]=useState('');
  const requestId=useRef(0);
  const options=useMemo(()=>effectiveOptions(draft,available),[draft,available]);
  const patch=(changes:Partial<Options>)=>setDraft(prev=>{
    const next={...prev,...changes};
    if(!canPackMedia(next))next.includeMedia=false;
    if(!canExportAvatars(next)||changes.format&&changes.format!==prev.format)next.includeAvatars=false;
    return next;
  });
  const {format,types,from,to,days,mediaTypes=defaultMediaTypes}=options;
  const invalidRange=range==='custom' && (!from||!to||from>to);
  const noTypes=typeMode==='custom'&&!types.length;
  const invalidFirst=scheduled&&(!first||!(Date.parse(first)>Date.now()));
  const total=options.groups.reduce((n,id)=>n+(stats[id]?.total??0),0);

  async function run(request:ExportRequest) {
    const seq=++requestId.current;
    setBusy(true);
    setError('');
    try {
      const result=await command(request) as ExportStatus|null;
      if(seq!==requestId.current||!result)return;
      setStatus(result);
      if(request.action==='schedule'){setScheduled(false);setTab('plans');}
      if(request.action==='start'||request.action==='run')setTab('history');
      if(request.action==='delete')setRemove('');
    } catch(e) {if(seq===requestId.current)setError(readableError(e));}
    finally {if(seq===requestId.current)setBusy(false);}
  }

  useEffect(()=>{
    if(busy)return;
    let alive=true;
    let timer:number;
    async function refresh(){
      const seq=requestId.current;
      try{
        const next=await command({action:'status'}) as ExportStatus;
        if(alive&&seq===requestId.current){setStatus(next);}
      }catch(e){if(alive&&seq===requestId.current)setError(readableError(e));}
      if(alive)timer=window.setTimeout(refresh,status.running?700:10000);
    }
    void refresh();
    return ()=>{alive=false;window.clearTimeout(timer);};
  },[busy,status.running?.id]);

  useEffect(()=>{
    setStats({});setStatError('');
    if(tab!=='edit'||invalidRange||noTypes||!available.length){setLoading(false);return;}
    let alive=true;
    setLoading(true);
    const timer=window.setTimeout(async()=>{
      try{
        for(let i=0;alive&&i<available.length;i+=100){
          const groups=available.slice(i,i+100).map(g=>g.id);
          const query={...initialOptions(),groups,from,to,days,types};
          const page=await command({action:'stats',groups,options:query}) as Stats;
          if(alive)setStats(prev=>({...prev,...page}));
        }
      }catch(e){if(alive)setStatError(readableError(e));}
      finally{if(alive)setLoading(false);}
    },180);
    return ()=>{alive=false;window.clearTimeout(timer);};
  },[available,tab,from,to,days,types,invalidRange,noTypes]);

  const active=status.running;
  const canLink=options.names!=='anonymous'&&!['chatlab-json','chatlab-jsonl','arkme-json','weclone'].includes(format);
  const invalid=invalidRange?'请选择有效的起止日期。':noTypes?'请至少选择一种消息类型。':
    options.includeMedia&&!mediaTypes.length?'请勾选需要的附件，或关闭打包。':
    format==='xlsx'&&!options.columns.length?'请选择需要的 Excel 列。':invalidFirst?'请选择未来的首次执行时间。':'';
  const ready=!busy&&!invalid&&options.groups.length>0&&status.folder&&(scheduled||!active);

  return <section ref={page} className="lib-page ex-page">
    <h1 className="lib-heading">导出中心</h1>
    <div className="ex-nav" role="group" aria-label="导出管理">
      {Object.entries(tabs).map(([key,label])=><button key={key} aria-pressed={tab===key}
        onClick={()=>setTab(key as keyof typeof tabs)}>{label}{key==='plans'&&status.schedules.length?' · '+status.schedules.length:''}</button>)}
    </div>
    {USE_MOCK&&<p className="ex-muted">演示模式 · 使用合成统计，不写入磁盘，也不执行定时计划。</p>}
    {error&&<div role="alert" className="ex-line ex-error">{error}<button className="ex-link" onClick={()=>void run({action:'status'})}>重新检查</button></div>}
    {active&&<section className="ex-progress">
      <div className="ex-line">
        <strong role="status">正在导出 {formats[active.format][0]}</strong>
        <span>已处理 {active.processed} / {active.total} 个会话 · {count(active.rows)} 条消息</span>
        <button className="lib-btn" disabled={busy} onClick={()=>void run({action:'cancel',id:active.id})}><X size={15}/>取消导出</button>
      </div>
      <progress aria-label="已处理会话" value={active.processed||undefined} max={active.total}/>
      <small>取消会保留已完成的文件。</small>
    </section>}
    {tab==='archive'&&<Archive onMediaChanged={onMediaChanged} section="moments" embedded notify={notify}/>}
    {tab==='tables'&&<Directory embedded groups={available} revision={revision} notify={notify} locate={locate} openRecord={openRecord}/>}
    {tab==='edit'&&<div className="ex-grid">
      <ConversationPicker groups={available} selected={options.groups} change={groups=>patch({groups})} stats={stats} loading={loading}/>
      <section className="ex-options">
        <h3>导出设置</h3>
        <label className="ex-field">文件格式<select value={format} onChange={e=>patch({format:e.target.value as Options['format']})}>
          {Object.entries(formats).map(([key,[name]])=><option key={key} value={key}>{name}</option>)}
        </select></label>
        <small>{formats[format][1]}</small>
        {format==='xlsx'&&<div className="ex-checks" role="group" aria-label="选择 Excel 列">
          {Object.entries(columns).map(([key,label])=><label key={key}><input type="checkbox" checked={options.columns.includes(key)}
            onChange={()=>patch({columns:toggle(options.columns,key)})}/>{label}</label>)}
        </div>}
        <label className="ex-field">时间范围<select value={range} onChange={e=>{
          const val=e.target.value;setRange(val);patch({from:undefined,to:undefined,days:Number(val)||undefined});
        }}>{Object.entries(ranges).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        {range==='custom'&&<div className="ex-dates">
          <DateField label="开始日期" value={from??''} max={to} change={from=>patch({from})}/>
          <DateField label="结束日期" value={to??''} min={from} change={to=>patch({to})}/>
        </div>}
        <label className="ex-field">消息类型<select value={typeMode} onChange={e=>{
          const val=e.target.value;setTypeMode(val);patch({types:val==='text'?[0]:[]});
        }}><option value="all">全部消息</option><option value="text">仅文本</option><option value="custom">按类型选择</option></select></label>
        {typeMode==='custom'&&<div className="ex-checks" role="group" aria-label="选择消息类型">
          {Object.entries(categories).map(([key,label])=><label key={key}><input type="checkbox" checked={types.includes(Number(key))}
            onChange={()=>patch({types:toggle(types,Number(key))})}/>{label}</label>)}
        </div>}
        {canExportAvatars(options)&&<label className="ex-check"><input type="checkbox" checked={!!options.includeAvatars}
          onChange={e=>patch({includeAvatars:e.target.checked})}/>附上本机会话和成员头像</label>}
        {canPackMedia(options)&&<label className="ex-check"><input type="checkbox" checked={!!options.includeMedia}
          onChange={e=>patch({includeMedia:e.target.checked})}/>打包已关联的本机媒体</label>}
        {options.includeMedia?<div className="ex-attachments">
          <div className="ex-checks" role="group" aria-label="选择附件类型">
            {Object.entries(attachmentNames).map(([key,label])=><label key={key}>
              <input type="checkbox" checked={mediaTypes.includes(Number(key))}
                onChange={()=>patch({mediaTypes:toggle(mediaTypes,Number(key))})}/>{label}
            </label>)}
          </div>
          {mediaTypes.includes(2)&&<label className="ex-check"><input type="checkbox" checked={options.includeTranscripts!==false}
            onChange={e=>patch({includeTranscripts:e.target.checked})}/>附上音频档案中的转写</label>}
          <small>办公文档支持 DOCX、XLSX 和 PPTX。只打包已匹配的附件，取消勾选仍保留消息正文。每个会话保存为 ZIP，附件合计上限 512 MB。</small>
        </div>:<small>{options.names==='anonymous'?'使用代称时不导出附件。':'默认只保留消息说明。HTML、Markdown、TXT、JSON、ChatLab 和 Arkme JSON 可附上本机媒体。'}</small>}
        <label className="ex-field">发送人<select value={options.names} onChange={e=>patch({names:e.target.value as Options['names']})}>
          <option value="display">已记录的名称</option><option value="remark">优先用备注</option><option value="roomName">优先用群昵称</option>
          <option value="nickname">优先用微信昵称</option><option value="id">微信 ID</option><option value="anonymous">使用代称</option>
        </select></label>
        {options.names==='anonymous'&&<small>替换会话名、发送人和标识。消息正文仍可能包含个人信息。</small>}
        {['remark','roomName','nickname'].includes(options.names)&&<small>取自「通讯录 → 从微信更新」保存的本机资料。没有对应称呼时，沿用聊天中已记录的名称。</small>}
        {canLink&&<label className="ex-check"><input type="checkbox" checked={options.linkedTodos} onChange={e=>patch({linkedTodos:e.target.checked})}/>附上关联待办标题</label>}
        <label className="ex-field">保存方式<select value={options.layout} onChange={e=>patch({layout:e.target.value as Options['layout']})}>
          <option value="fixed">固定目录</option><option value="job">每次新建目录</option>
        </select></label>
        {options.layout==='fixed'&&<label className="ex-field">同名文件<select value={options.mode} onChange={e=>patch({mode:e.target.value as Options['mode']})}>
          <option value="copy">保留副本</option><option value="overwrite">覆盖同名文件</option><option value="incremental">增量更新</option>
        </select></label>}
        {options.mode==='incremental'&&<small>跳过未变化的会话。其余会话按当前条件重新生成，已撤回内容同步移除。检测到手工修改时会保留原文件。</small>}
        {options.mode==='overwrite'&&<small>会替换同名导出文件，包括上次导出的较大范围。</small>}
        <div className="ex-destination">
          <button className="lib-btn" disabled={busy} onClick={()=>void run({action:'pickFolder'})}><FolderOpen size={16}/>{status.folder?'更改目录':'选择目录'}</button>
          <small>{status.folder??'请选择本地保存位置'}</small>
        </div>
        <label className="ex-check"><input type="checkbox" checked={scheduled} onChange={e=>setScheduled(e.target.checked)}/>定时导出</label>
        {scheduled&&<>
          <div className="ex-field">首次执行<DateField label="首次执行时间" withTime value={first} change={setFirst}/></div>
          <label className="ex-field">重复周期<select value={hours} onChange={e=>setHours(Number(e.target.value))}>
            {Object.entries(periods).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
          <small>应用运行且已解锁时执行。错过多个周期只会补一次，最近天数随执行时间滚动。</small>
        </>}
        {invalid&&<p role="alert" className="ex-error">{invalid}</p>}
        {statError&&<p role="alert" className="ex-error">统计失败 · {statError}</p>}
        <div className="ex-submit">
          <span>{options.groups.length} 个会话{!loading&&!statError?' · '+count(total)+' 条':''}</span>
          <button className="lib-btn primary" disabled={!ready} onClick={()=>void run(scheduled
            ?{action:'schedule',options,first:Math.floor(Date.parse(first)/1000),hours}:{action:'start',options})}>
            {scheduled?<CalendarClock size={16}/>:<Download size={16}/>}{scheduled?'保存计划':'开始导出'}
          </button>
        </div>
      </section>
    </div>}
    {tab==='history'&&<>
      {status.history.map(report=><HistoryItem report={report} key={report.id} open={()=>void run({action:'open',id:report.id})}/>)}
      {!status.history.length&&!active&&<p className="ex-muted">还没有导出记录。选择会话并完成导出后，可在这里打开目录。</p>}
      {!!status.history.length&&<small>当前账号最近 30 次记录</small>}
    </>}
    {tab==='plans'&&<>
      <div className="ex-line">
        <span className="ex-muted">仅在当前账号已解锁且 WePulse 运行时自动执行。</span>
        <button className="lib-btn" onClick={()=>{setScheduled(true);setTab('edit');}}><CalendarClock size={16}/>新建计划</button>
      </div>
      {status.schedules.map(p=><article key={p.id} className="ex-entry">
        <div className="ex-line">
          <strong>{periods[p.hours]} · {formats[p.spec.options.format][0]}{p.spec.options.includeMedia?' + 媒体 ZIP':''} · {p.spec.options.groups.length} 个会话</strong>
          <button className="lib-btn" disabled={busy||!!active} onClick={()=>void run({action:'run',id:p.id})}><Play size={14}/>立即执行</button>
          {remove===p.id?<><button className="lib-btn" disabled={busy} onClick={()=>void run({action:'delete',id:p.id})}>确认删除计划</button>
            <button className="ex-link" onClick={()=>setRemove('')}>取消</button></>
            :<button className="lib-btn" aria-label="删除计划" onClick={()=>setRemove(p.id)}><Trash2 size={15}/></button>}
        </div>
        <p>{p.spec.options.groups.map(id=>available.find(g=>g.id===id)?.name??'已停用会话').join('、')}</p>
        {p.spec.options.includeAvatars&&<small>附上本机会话和成员头像</small>}
        {p.spec.options.includeMedia&&<small>随附 {includedAttachments(p.spec.options)}</small>}
        <small>下次 {time(p.next*1000)} · {p.spec.folder}</small>
      </article>)}
      {!status.schedules.length&&<p className="ex-muted">暂无定时计划。可按天或按周把指定会话保存到本机。</p>}
    </>}
  </section>;
}
