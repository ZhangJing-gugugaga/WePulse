import { useEffect, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { AvatarPlan, GroupView } from '../ipc/contract';
import { chatKind } from '../lib/conversations';
import { Avatar } from './Avatar';
import { readableError } from './libraryModel';

const cancel=(ticket:string)=>void invokeCmd('library_avatars',{request:{action:'cancel',ticket}}).catch(()=>{});

export function ConversationAvatars({group,avatar,refresh}:{group:GroupView;avatar?:string;refresh:()=>void}){
  const room=chatKind(group)==='group';
  const [plan,setPlan]=useState<AvatarPlan>();
  const [busy,setBusy]=useState<'checking'|'saving'>();
  const [done,setDone]=useState(0);
  const [saved,setSaved]=useState(0);
  const [status,note]=useState('');
  const [error,fail]=useState('');
  const active=useRef<string|undefined>(undefined);
  const live=useRef(false);
  useEffect(()=>{
    live.current=true;
    return ()=>{
      live.current=false;
      if(active.current)cancel(active.current);
      active.current=undefined;
    };
  },[]);
  const check=async()=>{
    setBusy('checking');setPlan(undefined);fail('');note('');setDone(0);setSaved(0);
    try{
      const result=await invokeCmd('library_avatars',{request:{action:'check',room:group.id}},600_000);
      if(!result||!('count' in result))throw new Error('没有收到检查结果');
      if(!live.current){if(result.ticket)cancel(result.ticket);return;}
      active.current=result.ticket;
      setPlan(result);
    }catch(e){if(live.current)fail(readableError(e));}
    finally{if(live.current)setBusy(undefined);}
  };
  const stop=()=>{
    if(active.current)cancel(active.current);
    active.current=undefined;
    setPlan(undefined);setBusy(undefined);
    note(busy?'已停止，已保存的头像会保留。':'已取消，未联网下载。');
  };
  const download=async()=>{
    const ticket=active.current;
    if(!plan||!ticket||busy)return;
    setBusy('saving');
    let count=0;
    try{
      for(let i=0;i<plan.count;i++){
        const result=await invokeCmd('library_avatars',{request:{action:'download',ticket,consent:true}},30_000);
        if(active.current!==ticket)return;
        if(!result||!('saved' in result))throw new Error('没有收到保存结果');
        if(result.saved)count++;
        setDone(i+1);setSaved(count);
      }
      note(count===plan.count?'已补齐可用头像。':'部分图片不可用或已超出本机容量，可稍后重新检查。');
    }catch(e){
      if(active.current===ticket){cancel(ticket);fail(readableError(e));}
    }finally{
      if(active.current===ticket){
        active.current=undefined;setPlan(undefined);setBusy(undefined);
      }
      if(count)refresh();
    }
  };
  return <section className="cd-avatars">
    <div className="cd-avatar-title">
      <Avatar group={room} name={group.name} handle={avatar}/>
      <div><h3>{room?'补齐群头像和发言人头像':'补齐私聊头像'}</h3>
        <small>已有头像保持不变。只处理本会话中可见的微信记录。</small></div>
    </div>
    {USE_MOCK&&<small>演示模式 · 不读取微信，不联网或保存图片。</small>}
    {plan?<div role="status">
      <strong>{plan.missing===0?'本机头像已齐全':plan.count?'可补齐 '+plan.count+' 张头像':'没有找到可用的微信头像地址'}</strong>
      {plan.missing>plan.count&&<p>还有 {plan.missing-plan.count} 张缺少可用来源，将继续显示默认图标。</p>}
      {plan.ticket&&<p>确认后只向 {plan.host} 请求图片。对方能看到图片地址和你的 IP，收不到聊天正文。</p>}
      {busy==='saving'&&<progress aria-label="头像下载进度" value={done} max={plan.count}/>}
    </div>:!status&&!error&&<p>先从当前微信账号的通讯录检查头像来源。检查时不联网，确认后才下载。</p>}
    {busy==='saving'&&<small role="status">已处理 {done} / {plan?.count} 张，离开本页会停止后续下载。</small>}
    {(status||saved>0)&&<p role="status">{saved>0&&'已保存 '+saved+' 张。'}{status}</p>}
    {error&&<p role="alert">{error}</p>}
    <small>头像用于本机聊天和通讯录。导出时可选附带，在「本机媒体档案」中可清除。</small>
    <footer>
      {plan?.ticket?<><button className="lib-btn" onClick={stop}>{busy?'停止下载':'取消'}</button>
        {!busy&&<button className="lib-btn primary" onClick={()=>void download()}><Download/>确认下载 {plan.count} 张</button>}</>:
        <button className="lib-btn primary" disabled={!!busy} onClick={()=>void check()}><Search/>{busy?'正在检查…':status||error||plan?'重新检查':'检查头像来源'}</button>}
    </footer>
  </section>;
}
