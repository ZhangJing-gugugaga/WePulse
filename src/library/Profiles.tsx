import { useEffect, useState } from 'react';
import { PlugZap, Bell, Check, ChevronRight, UserRound } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { GroupView, ProfileState, MessageAlerts } from '../ipc/contract';
import { localStamp, readableError } from './libraryModel';

interface Props {integration:()=>void;groups:GroupView[];settings:()=>void;notify:(s:string)=>void}
export function Profiles({groups,settings,notify,integration}:Props){
  const [profile,setProfile]=useState<ProfileState>();
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  const [keyword,setKeyword]=useState('');
  const [retry,again]=useState(0);
  useEffect(()=>{
    let active=true;
    fail('');
    invokeCmd('library_preferences',{}).then(result=>{if(active)setProfile(result);}).catch(e=>{if(active)fail(readableError(e));});
    return ()=>{active=false;};
  },[retry]);
  const alerts=profile?.alerts;
  const update=(patch:Partial<MessageAlerts>)=>setProfile(s=>s&&({...s,alerts:{...s.alerts,...patch}}));
  const save=async(selected?:string)=>{
    setBusy(true);fail('');
    try{
      const current=profile?.accounts.find(a=>a.current)?.key;
      const next=await invokeCmd('library_preferences',selected?{selected}:{current,alerts});
      setProfile(next);notify(selected?'已切换本机账号':'新消息通知设置已保存');
    }catch(e){fail(readableError(e));}finally{setBusy(false);}
  };
  const matches=groups.filter(g=>g.name.toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase()));
  return <section className="lib-page lb-profiles">
    <h1>账号与消息通知</h1>
    <p>切换 WePulse 中保存的资料。读取新消息时，请在微信登录同一账号。</p>
    {profile?.accounts.map((account,index)=><button className="lb-account" disabled={busy||account.current} key={account.key} onClick={()=>void save(account.key)}>
      <UserRound/><span>账号 {index+1} · {account.label}<small>{account.lastAt?'最近读取 '+localStamp(account.lastAt):'暂无读取记录'}</small></span>
      {account.current?<><Check size={16}/>正在使用</>:<>切换<ChevronRight size={16}/></>}
    </button>)}
    <button className="lb-link" onClick={settings}>连接微信与管理已选会话 <ChevronRight size={15}/></button>
    <button className="lb-link" onClick={integration}><PlugZap size={15}/>接口与集成 <ChevronRight size={15}/></button>
    <h2><Bell size={18}/>新消息桌面通知</h2>
    <p>手动或定时读取后，按批次汇总收到的新消息。通知不显示正文，遵守提醒暂停和免打扰时间。</p>
    {alerts&&!!profile?.accounts.length&&<>
      <label><input type="checkbox" checked={alerts.enabled} onChange={e=>update({enabled:e.target.checked})}/>接收新消息通知</label>
      {alerts.enabled&&<>
        <div className="lb-tabs">
          <button aria-pressed={!alerts.only} onClick={()=>{if(alerts.only)update({only:false,groups:[]});}}>排除以下会话</button>
          <button aria-pressed={alerts.only} onClick={()=>{if(!alerts.only)update({only:true,groups:[]});}}>仅接收以下会话</button>
        </div>
        <input aria-label="筛选通知会话" placeholder="搜索已选会话" value={keyword} onChange={e=>setKeyword(e.target.value)}/>
        <div className="lb-choices">{matches.map(g=><label key={g.id}><input type="checkbox" checked={alerts.groups.includes(g.id)}
          onChange={e=>update({groups:e.target.checked?[...alerts.groups,g.id]:alerts.groups.filter(id=>id!==g.id)})}/>{g.name}</label>)}
          {!matches.length&&<small>没有匹配的已选会话</small>}</div>
        <p>{alerts.only?'仅接收 '+alerts.groups.length+' 个会话':'已排除 '+alerts.groups.length+' 个会话'} · {alerts.only&&!alerts.groups.length?'请先选择会话':'初次整理和历史回溯不弹窗'}</p>
      </>}
      <button className="lib-btn primary" disabled={busy||alerts.enabled&&alerts.only&&!alerts.groups.length} onClick={()=>void save()}>保存通知设置</button>
    </>}
    {error&&<p role="alert">{error}<button className="lb-link" onClick={()=>again(n=>n+1)}>重新读取</button></p>}
  </section>;
}
