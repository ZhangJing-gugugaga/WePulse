import { useEffect, useState } from 'react';
import { PlugZap, Bell, BellOff, Check, ChevronRight, UserRound } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { GroupView, ProfileState, MessageAlerts, MuteSettings } from '../ipc/contract';
import { localStamp, readableError } from './libraryModel';
import { SessionChoices } from './SessionChoices';

function MuteOptions({groups,profile,change,busy}:{
  groups:GroupView[];profile:ProfileState;change:(mute:MuteSettings)=>void;busy:boolean;
}){
  const {noticeFlags,alerts:{mute}}=profile;
  const known=groups.filter(g=>typeof noticeFlags[g.id]==='boolean');
  const rooms=known.filter(g=>g.kind==='group');
  const muted=known.filter(g=>g.kind==='group'?noticeFlags[g.id]===mute.groupValue:noticeFlags[g.id]);
  const mutedIds=new Set(muted.map(g=>g.id));
  const patch=(value:Partial<MuteSettings>)=>change({...mute,...value});
  return <section className="lb-mutes" aria-label="微信免打扰">
    <h2><BellOff size={18}/>微信免打扰</h2>
    {!known.length?<p>还没有可用的免打扰信息。请到「通讯录 → 微信通讯录」更新本机资料。</p>:<>
      <p>使用上次更新的微信通讯录。没有免打扰记录的会话仍按原设置处理。</p>
      {!!rooms.length&&(mute.groupValue===null
        ?<label>核对群聊
          <select aria-label="选择已在微信设为免打扰的群" value="" disabled={busy}
            onChange={e=>patch({groupValue:noticeFlags[e.target.value]??null})}>
            <option value="">选一个已在微信设为免打扰的群</option>
            {rooms.map(g=><option value={g.id} key={g.id}>{g.name}</option>)}
          </select>
          <small>核对前只识别私聊</small>
        </label>
        :<div>已核对群聊 <button title="重新选择并清空群聊例外，保存后生效" className="lb-link" disabled={busy} onClick={()=>{
          const ids=new Set(rooms.map(g=>g.id));
          patch({groupValue:null,notifyExceptions:mute.notifyExceptions.filter(id=>!ids.has(id)),
            pushExceptions:mute.pushExceptions.filter(id=>!ids.has(id))});
        }}>重新核对</button></div>)}
      <p aria-live="polite">识别到 {muted.length} 个免打扰会话。例外仍受各自的会话范围限制。</p>
      {(['notify','push'] as const).map(channel=>{
        const label=channel==='notify'?'桌面通知':'接口推送';
        const all=channel==='notify'?'notifyMuted':'pushMuted';
        const exceptions=channel==='notify'?'notifyExceptions':'pushExceptions';
        const selected=mute[exceptions].filter(id=>mutedIds.has(id));
        return <div key={channel}>
          <label><input type="checkbox" disabled={busy} checked={!mute[all]} onChange={e=>patch({[all]:!e.target.checked})}/>
            {label}跳过免打扰会话</label>
          {mute[all]||!muted.length?null:<details>
            <summary><ChevronRight size={15}/>{label}例外 · {selected.length}</summary>
            <SessionChoices label={'搜索'+label+'例外'} groups={muted} selected={mute[exceptions]} disabled={busy}
              change={ids=>patch({[exceptions]:ids})}/>
          </details>}
        </div>;
      })}
      <small>不影响待办提醒。更改推送规则或更新通讯录后，现有订阅需要重新连接。</small>
    </>}
  </section>;
}

interface Props {integration:()=>void;groups:GroupView[];settings:()=>void;notify:(s:string)=>void}
export function Profiles({groups,settings,notify,integration}:Props){
  const [profile,setProfile]=useState<ProfileState>();
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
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
  return <section className="lib-page lb-profiles">
    <h1>账号与消息通知</h1>
    <p>切换 WePulse 中保存的资料。读取新消息时，请在微信登录同一账号。</p>
    <div className="lb-accounts">{profile?.accounts.map((account,index)=><button className="lb-account" disabled={busy||account.current} key={account.key} onClick={()=>void save(account.key)}>
      <UserRound/><span>账号 {index+1} · {account.label}<small>{account.lastAt?'最近读取 '+localStamp(account.lastAt):'暂无读取记录'}</small></span>
      {account.current?<><Check size={16}/>正在使用</>:<>切换<ChevronRight size={16}/></>}
    </button>)}</div>
    <button className="lb-link" onClick={settings}>连接微信与管理已选会话 <ChevronRight size={15}/></button>
    <button className="lb-link" onClick={integration}><PlugZap size={15}/>接口与集成 <ChevronRight size={15}/></button>
    {alerts&&!!profile?.accounts.length&&<>
    <div className="lb-alert-options">
    <section>
      <h2><Bell size={18}/>新消息桌面通知</h2>
      <p>只显示新消息数量。WePulse 运行时，点击横幅可回到这批消息中最新的一条。暂停提醒或免打扰时不弹窗。</p>
      <label><input type="checkbox" disabled={busy} checked={alerts.enabled} onChange={e=>update({enabled:e.target.checked})}/>接收新消息通知</label>
      {alerts.enabled&&<>
        <div className="lb-tabs">
          <button aria-pressed={!alerts.only} onClick={()=>{if(alerts.only)update({only:false,groups:[]});}}>排除以下会话</button>
          <button aria-pressed={alerts.only} onClick={()=>{if(!alerts.only)update({only:true,groups:[]});}}>仅接收以下会话</button>
        </div>
        <SessionChoices label="筛选通知会话" groups={groups} selected={alerts.groups} change={groups=>update({groups})} disabled={busy}/>
        <p>{alerts.only?'仅接收 '+alerts.groups.length+' 个会话':'已排除 '+alerts.groups.length+' 个会话'} · {alerts.only&&!alerts.groups.length?'请先选择会话':'初次整理和历史回溯不弹窗'}</p>
      </>}
    </section>
    <MuteOptions groups={groups} profile={profile} busy={busy} change={mute=>update({mute})}/>
    </div>
      <button className="lib-btn primary" disabled={busy||alerts.enabled&&alerts.only&&!alerts.groups.length} onClick={()=>void save()}>保存通知设置</button>
    </>}
    {profile&&!profile.accounts.length&&<p>连接微信并选好会话后，就能设置新消息通知。</p>}
    {error&&<p role="alert">{error}<button className="lb-link" onClick={()=>again(n=>n+1)}>重新读取</button></p>}
  </section>;
}
