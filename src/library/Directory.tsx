import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, Download, RefreshCw, Search, Trash2, UsersRound, X } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { GroupView } from '../ipc/contract';
import { Avatar } from './Avatar';
import { filterRange, readableError } from './libraryModel';

const labels={contacts:'已选会话',directory:'微信通讯录',roster:'群名单',members:'发言成员',payments:'转账与红包',calls:'通话记录',withdrawals:'撤回记录',verifications:'好友验证',interactions:'朋友圈互动',searches:'搜索记录'};
export type OpenRecord=(area:'moments'|'search',value:string,group?:string)=>void;
const personTabs=new Set(['contacts','directory','roster','members']);
export type Dataset=keyof typeof labels;
const fileLabels={xlsx:'Excel',csv:'CSV',json:'JSON',vcf:'vCard',html:'HTML'};
type Format=keyof typeof fileLabels;
export type TableRequest={dataset:Dataset;from?:string;to?:string;groupId?:string;memberId?:string;offset?:number;format?:Format;keyword?:string;kind?:string};
export type TableData={name:string;columns:string[];more:boolean;rows:{avatar?:string;message?:number;group:string;values:string[]}[]};
type Saved={name:string;rows:number};
interface Props {
  groups:GroupView[];initial?:string;records?:boolean;embedded?:boolean;revision:number;
  searches?:boolean;openRecord:OpenRecord;
  locate:(group:string,id?:number)=>void;notify:(s:string)=>void;
}

function CommonGroups({memberId,locate}:{memberId:string;locate:Props['locate']}){
  const [offset,change]=useState(0);
  const [page,show]=useState<TableData>();
  const [error,fail]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let live=true;
    show(undefined);fail('');
    invokeCmd('library_table',{request:{dataset:'roster',memberId,offset}}).then(result=>{
      if(live&&result&&'columns' in result)show(result);
    }).catch(e=>{if(live)fail(readableError(e));});
    return ()=>{live=false;};
  },[memberId,offset,attempt]);
  return <section className="lb-common" aria-label="共同群聊">
    <h3>共同群聊</h3>
    {error?<p role="alert">{error} <button className="lb-link" onClick={()=>retry(n=>n+1)}>重试</button></p>
      :!page?<small role="status">正在查找群名单…</small>
      :!page.rows.length?<small>已选群的本机名单中没有找到该成员。</small>
      :<div>{page.rows.map(row=><button key={row.group} onClick={()=>locate(row.group)}>
        <UsersRound size={16}/><span>{row.values[2]}</span>
        <small>{[row.values[4],row.values[3]].filter(Boolean).join(' · ')}</small><ChevronRight size={14}/>
      </button>)}</div>}
    {(!!offset||page?.more)&&<footer>
      <button className="lb-link" disabled={!offset} onClick={()=>change(offset-80)}>上一页</button>
      <button className="lb-link" disabled={!page?.more} onClick={()=>change(offset+80)}>下一页</button>
    </footer>}
  </section>;
}

export function Directory({groups,initial,records,embedded,revision,locate,notify,searches,openRecord}:Props){
  const [dataset,select]=useState<Dataset>(searches?'searches':records?'payments':initial?'members':'contacts');
  const [query,change]=useState<TableRequest>({dataset,groupId:initial});
  const [data,show]=useState<TableData>();
  const [format,setFormat]=useState<Format>('xlsx');
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [start,setStart]=useState('');
  const [end,setEnd]=useState('');
  const [attempt,retry]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  const [action,setAction]=useState<'refresh'|'clear'>();
  const [profile,inspect]=useState<TableData['rows'][number]>();
  const [problem,report]=useState('');
  const contacts=dataset==='contacts'||dataset==='directory', people=personTabs.has(dataset);
  const synced=dataset==='directory'||dataset==='roster';
  const history=dataset==='searches',interactions=dataset==='interactions';
  const matches=groups.filter(g=>!people||g.kind==='group');
  const choices=(Object.keys(labels) as Dataset[]).filter(d=>embedded||!!records===!personTabs.has(d));
  const setDataset=(d:Dataset)=>{
    const room=(d==='members'||d==='roster')&&(dataset==='members'||dataset==='roster')?query.groupId:undefined;
    select(d);change({dataset:d,groupId:room});setFormat('xlsx');setStart('');setEnd('');
  };
  const open=(next:'refresh'|'clear'|TableData['rows'][number])=>{
    if(typeof next!=='string'&&history){openRecord('search',next.values[1]!,next.group||undefined);return;}
    if(typeof next!=='string'&&interactions){openRecord('moments',next.group);return;}
    if(typeof next!=='string'&&!synced){locate(next.group,next.message??undefined);return;}
    inspect(typeof next==='string'?undefined:next);
    setAction(typeof next==='string'?next:undefined);report('');
    dialog.current?.showModal();
  };
  const removeSearch=async(id?:number)=>{
    if(busy)return;
    wait(true);report('');
    try{
      await invokeCmd('library_search_history',{request:id?{action:'remove',id}:{action:'clear'}});
      dialog.current?.close();change(q=>({...q,offset:0}));
      notify(id?'已移除这条搜索记录':'当前账号的搜索记录已清除');
    }catch(e){if(id)fail(readableError(e));else report(readableError(e));}
    finally{wait(false);}
  };
  const sync=async()=>{
    if(!action||busy)return;
    wait(true);report('');
    try{
      const result=await invokeCmd('library_directory',{action},600000);
      dialog.current?.close();
      notify(action==='clear'?'本机通讯录和群名单已清除':`已更新 ${result.contacts} 个联系人、${result.groups} 个群的 ${result.members} 条成员资料`);
      change({dataset,groupId:query.groupId});
    }catch(e){report(readableError(e));}
    finally{wait(false);}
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
  const heading=history?'清除搜索记录':action==='clear'?'清除本机通讯录':action==='refresh'?'从微信更新通讯录':profile?.values[0]||'联系人资料';
  const canLocate=profile&&groups.some(g=>g.id===profile.group);
  const visible=dataset==='roster'?[0,2,3,4]:dataset==='directory'?[0,2,3,5]:data?.columns.map((_,i)=>i)??[];
  return <section className={embedded?'lb-contacts':'lib-page lb-contacts'}>
    {!embedded&&<h1>{records?'其他资料':'通讯录'}</h1>}
    <nav className="lb-tabs">{choices.map(d=><button key={d} onClick={()=>setDataset(d)} aria-pressed={dataset===d}>{labels[d]}</button>)}</nav>
    {history?<div className="lb-directory-actions">
      <small>仅保留在 WePulse 主动保存的最近 200 条搜索。点击记录，按原关键词和会话范围重新搜索。</small>
      <button className="lb-link" disabled={busy} onClick={()=>open('clear')}>清除搜索记录</button>
    </div>:interactions?<p>来自本机朋友圈档案。按原动态发布时间筛选，点击互动查看原动态。</p>:synced?<div className="lb-directory-actions">
      <small>{dataset==='directory'?'包含未选会话的联系人。点击查看资料。':'按本机群名单显示身份，含未发言成员。'}{data?.rows[0]&&' 更新于 '+data.rows[0].values.at(-1)}</small>
      <button className="lib-btn" disabled={busy} onClick={()=>open('refresh')}><RefreshCw/>从微信更新</button>
      <button className="lb-link" disabled={busy} onClick={()=>open('clear')}>清除本机副本</button>
    </div>:<p>{contacts?'按已选会话整理，点击联系人进入聊天记录。':dataset==='members'?'按群和发言次数排列。仅统计已读取消息中可识别的成员。':dataset==='withdrawals'?'已撤回消息只保留时间和会话信息。':'根据本机已读取的微信消息分类，点击记录查看上下文。'}</p>}
    <div className="lb-filters">
      <label className="lb-find"><Search/><input aria-label="搜索资料" placeholder={'搜索'+labels[dataset]} value={query.keyword||''} onChange={e=>update({keyword:e.target.value})}/></label>
      {interactions?<select aria-label="互动类型" value={query.kind||''} onChange={e=>update({kind:e.target.value})}><option value="">全部互动</option><option>点赞</option><option>评论</option></select>:
      contacts?<select aria-label="联系人类型" value={query.kind||''} onChange={e=>update({kind:e.target.value})}><option value="">全部类型</option><option>好友</option><option>群聊</option><option>公众号</option>{synced&&<><option>曾经的好友</option><option>企业微信</option></>}</select>:
      <select aria-label="资料所属会话" value={query.groupId||''} onChange={e=>update({groupId:e.target.value||undefined})}><option value="">全部{people?'群聊':'会话'}</option>{matches.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}</select>}
      {dataset==='roster'&&<select aria-label="群成员身份" value={query.kind||''} onChange={e=>update({kind:e.target.value})}>
        <option value="">全部身份</option><option>群主</option><option>管理员</option><option>成员</option>
      </select>}
      {!contacts&&!synced&&<div className="lb-dates"><input aria-label="开始日期" type="date" value={start} onChange={e=>{setStart(e.target.value);update(filterRange(e.target.value,end));}}/> 至 <input aria-label="结束日期" type="date" value={end} onChange={e=>{setEnd(e.target.value);update(filterRange(start,e.target.value));}}/></div>}
      <select aria-label="资料导出格式" value={format} onChange={e=>setFormat(e.target.value as Format)}>{(Object.keys(fileLabels) as Format[]).filter(f=>f==='vcf'?contacts:f!=='html'||people).map(f=><option key={f} value={f}>{fileLabels[f]}</option>)}</select>
      <button className="lib-btn primary" disabled={!data?.rows.length||busy} onClick={()=>void save()}><Download/>{busy?'正在导出…':'导出'+labels[dataset]}</button>
    </div>
    {error&&<p className="lb-error" role="alert">{error}<button className="lb-link" onClick={()=>retry(n=>n+1)}>重试</button></p>}
    {!data&&!error?<p role="status">正在读取…</p>:data?.rows.length===0?<div className="lb-empty"><UsersRound size={28}/><h3>没有匹配的{labels[dataset]}</h3>
      {dataset==='roster'&&query.kind==='管理员'&&<small>当前筛选范围内没有明确标为管理员的成员。</small>}
      {synced&&!query.keyword&&!query.kind&&<small>点击「从微信更新」读取本机可用资料。{dataset==='roster'&&'缺少名单时可切到「发言成员」查看聊天统计。'}</small>}</div>:
      <div className="lb-data"><table><thead><tr>{visible.map(i=><th key={i}>{data?.columns[i]}</th>)}<th/></tr></thead><tbody>{data?.rows.map((r,i)=><tr key={i} onClick={()=>open(r)}>
        {visible.map(j=><td key={j}>{j===0?<button onClick={e=>{e.stopPropagation();open(r);}}>{r.avatar&&<Avatar handle={r.avatar} name={r.values[0]||''}/>}{r.values[j]||'查看会话'}</button>:r.values[j]||'—'}</td>)}<td>{history?<button className="lb-icon" aria-label="移除搜索记录" title="移除搜索记录" disabled={busy} onClick={e=>{e.stopPropagation();if(r.message)void removeSearch(r.message);}}><Trash2/></button>:<ChevronRight size={14}/>}</td>
      </tr>)}</tbody></table></div>}
    {(offset>0||data?.more)&&<div className="lb-dates"><button className="lib-btn" disabled={!offset} onClick={()=>update({offset:offset-80})}><ArrowLeft/>上一页</button>
      第 {offset/80+1} 页<button className="lib-btn" disabled={!data?.more} onClick={()=>update({offset:offset+80})}>下一页<ArrowRight/></button></div>}
    <dialog ref={dialog} className="lb-dialog lb-profile" aria-label={heading} onCancel={e=>{if(busy)e.preventDefault();}} onClose={()=>{inspect(undefined);setAction(undefined);}}>
      <div><header>{profile?.avatar&&<Avatar handle={profile.avatar} name={heading}/>}<h2>{heading}</h2><button className="lb-icon" disabled={busy} aria-label="关闭" onClick={()=>dialog.current?.close()}><X/></button></header>
        {profile?<><dl>{data?.columns.map((name,i)=>i>0&&profile.values[i]?<div key={name}><dt>{name}</dt><dd>{profile.values[i]}</dd></div>:null)}</dl>
          {profile.values[1]&&(dataset==='roster'||(dataset==='directory'&&!['群聊','公众号'].includes(profile.values[2]!)))&&
            <CommonGroups key={revision} memberId={profile.values[1]} locate={locate}/>}
          {canLocate?<button className="lib-btn primary" onClick={()=>locate(profile.group)}>{dataset==='roster'?'查看群聊':'打开聊天记录'}</button>:<small>当前没有授权查看这个会话的聊天记录。</small>}
          {canLocate&&dataset==='directory'&&profile.values[2]==='群聊'&&<button className="lib-btn" onClick={()=>{dialog.current?.close();select('roster');change({dataset:'roster',groupId:profile.group});setFormat('xlsx');}}>查看群名单</button>}
        </>:<><p>{history?'清除当前账号保存的全部搜索关键词和会话范围，包括筛选条件以外的记录。聊天和待办都会保留。':action==='refresh'?'读取当前微信账号的联系人资料（含未勾选的联系人和免打扰标记）及已选群的名单、置顶消息编号，替换本机副本。不会勾选新会话、读取额外的聊天正文或发送给 AI。现有消息订阅需要重新连接。':'将移除这个账号保存在 WePulse 的全部联系人资料、群名单和置顶消息编号。同时重置微信免打扰设置和例外，现有消息订阅需要重新连接。已选会话、聊天、待办、导出文件和微信资料都会保留。'}</p>
          {problem&&<p className="lb-error" role="alert">{problem}</p>}
          <footer><button className="lib-btn" disabled={busy} onClick={()=>dialog.current?.close()}>取消</button>
          <button className="lib-btn primary" disabled={busy} onClick={()=>void (history?removeSearch():sync())}>{busy?'正在处理…':action==='refresh'?'确认更新':'确认清除'}</button></footer></>}
      </div>
    </dialog>
  </section>;
}
