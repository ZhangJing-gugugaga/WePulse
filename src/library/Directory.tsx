import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, Download, Search, UsersRound } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { GroupView } from '../ipc/contract';
import { filterRange, readableError } from './libraryModel';

const labels={contacts:'通讯录',members:'发言成员',payments:'转账与红包',calls:'通话记录',withdrawals:'撤回记录',verifications:'好友验证'};
export type Dataset=keyof typeof labels;
const fileLabels={xlsx:'Excel',csv:'CSV',json:'JSON',vcf:'vCard',html:'HTML'};
type Format=keyof typeof fileLabels;
export type TableRequest={dataset:Dataset;from?:string;to?:string;groupId?:string;offset?:number;format?:Format;keyword?:string;kind?:string};
export type TableData={name:string;columns:string[];more:boolean;rows:{message?:number;group:string;values:string[]}[]};
type Saved={name:string;rows:number};
interface Props {
  groups:GroupView[];initial?:string;records?:boolean;embedded?:boolean;revision:number;
  locate:(group:string,id?:number)=>void;notify:(s:string)=>void;
}

export function Directory({groups,initial,records,embedded,revision,locate,notify}:Props){
  const [dataset,select]=useState<Dataset>(records?'payments':initial?'members':'contacts');
  const [query,change]=useState<TableRequest>({dataset,groupId:initial});
  const [data,show]=useState<TableData>();
  const [format,setFormat]=useState<Format>('xlsx');
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [start,setStart]=useState('');
  const [end,setEnd]=useState('');
  const [attempt,retry]=useState(0);
  const contacts=dataset==='contacts', people=contacts||dataset==='members';
  const matches=groups.filter(g=>dataset!=='members'||g.kind==='group');
  const choices=(Object.keys(labels) as Dataset[]).filter(d=>embedded||!!records===(d!=='contacts'&&d!=='members'));
  const setDataset=(d:Dataset)=>{
    select(d);change({dataset:d});setFormat('xlsx');setStart('');setEnd('');
  };
  const update=(patch:Partial<TableRequest>)=>change(prev=>({...prev,offset:0,...patch}));
  useEffect(()=>{
    let live=true;
    show(undefined);fail('');
    if(start&&end&&start>end){fail('开始日期不能晚于结束日期');return;}
    const timer=window.setTimeout(()=>{
      invokeCmd('library_table',{request:query}).then(t=>{if(live)show(t as TableData);}).catch(e=>{if(live)fail(readableError(e));});
    },query.keyword?180:0);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[query,attempt,start,end,revision]);
  const save=async()=>{
    wait(true);fail('');
    try{
      const result=await invokeCmd('library_table',{request:{...query,format}},600000) as Saved|null;
      if(result)notify(USE_MOCK?'演示模式不会写入磁盘':'已导出 '+result.rows+' 条资料 · '+result.name);
    }catch(e){fail(readableError(e));}
    finally{wait(false);}
  };
  const offset=query.offset||0;
  return <section className={embedded?'lb-contacts':'lib-page lb-contacts'}>
    {!embedded&&<h1>{records?'其他资料':'通讯录'}</h1>}
    <nav className="lb-tabs">{choices.map(d=><button key={d} onClick={()=>setDataset(d)} aria-pressed={dataset===d}>{labels[d]}</button>)}</nav>
    <p>{contacts?'按已选会话整理，点击联系人进入聊天记录。':dataset==='members'?'按群和发言次数排列。仅统计已读取消息中可识别的成员。':dataset==='withdrawals'?'已撤回消息只保留时间和会话信息。':'根据本机已读取的微信消息分类，点击记录查看上下文。'}</p>
    <div className="lb-filters">
      <label className="lb-find"><Search/><input aria-label="搜索资料" placeholder={'搜索'+labels[dataset]} value={query.keyword||''} onChange={e=>update({keyword:e.target.value})}/></label>
      {contacts?<select aria-label="联系人类型" value={query.kind||''} onChange={e=>update({kind:e.target.value})}><option value="">全部类型</option><option>好友</option><option>群聊</option><option>公众号</option></select>:
      <select aria-label="资料所属会话" value={query.groupId||''} onChange={e=>update({groupId:e.target.value||undefined})}><option value="">全部{people?'群聊':'会话'}</option>{matches.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}</select>}
      {!contacts&&<div className="lb-dates"><input aria-label="开始日期" type="date" value={start} onChange={e=>{setStart(e.target.value);update(filterRange(e.target.value,end));}}/> 至 <input aria-label="结束日期" type="date" value={end} onChange={e=>{setEnd(e.target.value);update(filterRange(start,e.target.value));}}/></div>}
      <select aria-label="资料导出格式" value={format} onChange={e=>setFormat(e.target.value as Format)}>{(Object.keys(fileLabels) as Format[]).filter(f=>f==='vcf'?contacts:f!=='html'||people).map(f=><option key={f} value={f}>{fileLabels[f]}</option>)}</select>
      <button className="lib-btn primary" disabled={!data?.rows.length||busy} onClick={()=>void save()}><Download/>{busy?'正在导出…':'导出'+labels[dataset]}</button>
    </div>
    {error&&<p className="lb-error" role="alert">{error}<button className="lb-link" onClick={()=>retry(n=>n+1)}>重试</button></p>}
    {!data&&!error?<p role="status">正在读取…</p>:data?.rows.length===0?<div className="lb-empty"><UsersRound size={28}/><h3>没有匹配的{labels[dataset]}</h3></div>:
      <div className="lb-data"><table><thead><tr>{data?.columns.map(c=><th key={c}>{c}</th>)}<th/></tr></thead><tbody>{data?.rows.map((r,i)=><tr key={i} onClick={()=>locate(r.group,r.message??undefined)}>
        {r.values.map((v,j)=><td key={j}>{j===0?<button onClick={e=>{e.stopPropagation();locate(r.group,r.message??undefined);}}>{v||'查看会话'}</button>:v||'—'}</td>)}<td><ChevronRight size={14}/></td>
      </tr>)}</tbody></table></div>}
    {(offset>0||data?.more)&&<div className="lb-dates"><button className="lib-btn" disabled={!offset} onClick={()=>update({offset:offset-80})}><ArrowLeft/>上一页</button>
      第 {offset/80+1} 页<button className="lib-btn" disabled={!data?.more} onClick={()=>update({offset:offset+80})}>下一页<ArrowRight/></button></div>}
  </section>;
}
