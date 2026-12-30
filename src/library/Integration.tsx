import { useEffect, useState } from 'react';
import { ChevronRight, Clipboard, PlugZap, RefreshCw, Square } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { CommandArgs, CommandResult, GroupView, PushFilter } from '../ipc/contract';
import { readableError } from './libraryModel';
import { Dialog } from './MediaGrid';
import { SessionChoices } from './SessionChoices';

function scopeLabel(filter:PushFilter){
  if(filter.mode==='all')return '全部已选会话';
  if(filter.mode==='except')return '已排除 '+filter.groups.length+' 个会话';
  return filter.groups.length?'仅推送 '+filter.groups.length+' 个会话':'尚未选择，暂不推送消息';
}

export function Integration({groups,notify}:{groups:GroupView[];notify:(s:string)=>void}){
  const [draft,edit]=useState<PushFilter>();
  const [service,setService]=useState<CommandResult<'library_integration'>>();
  const [port,setPort]=useState('5031');
  const [archives,allowArchives]=useState(false);
  const [directory,allowDirectory]=useState(false);
  const [chatMedia,allowChatMedia]=useState(false);
  const [hosts,setHosts]=useState<string>();
  const [push,setPush]=useState(false);
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [retry,reload]=useState(0);
  const [rotate,confirm]=useState(false);
  useEffect(()=>{
    let live=true;
    fail('');
    invokeCmd('library_integration',{action:'status'}).then(s=>{
      if(live){setService(s);setPort(String(s.port));setPush(s.push);allowArchives(s.archives);allowDirectory(s.directory);allowChatMedia(s.chatMedia);}
    }).catch(e=>{if(live)fail(readableError(e));});
    return ()=>{live=false;};
  },[retry]);
  const act=async(action:CommandArgs<'library_integration'>['action'])=>{
    if(busy)return;
    wait(true);fail('');
    try{
      const result=await invokeCmd('library_integration',{action,current:service?.current,
        ...(action==='start'?{port:Number(port),push,archives,directory,chatMedia}:{}),
        ...(action==='start'&&hosts!==undefined?{mediaHosts:hosts.split(/[\s,，]+/).filter(Boolean)}:{}),
        ...(action==='filter'?{filter:draft}:{})});
      setService(result);confirm(false);
      if(action==='stop'||action==='start')setHosts(undefined);
      if(action==='filter'){edit(undefined);notify('订阅范围已保存');}
      if(action==='copyPush')notify('订阅地址已复制，令牌需单独填写');
      if(action==='copy')notify('访问令牌已复制，请保管好剪贴板内容');
      if(action==='rotate')notify('已更换令牌，旧客户端已断开');
    }catch(e){fail(readableError(e));}finally{wait(false);}
  };
  const base='http://127.0.0.1:'+(service?.running?service.port:port);
  const scope=service&&<button type="button" className="lb-link lb-push-scope" disabled={busy}
    onClick={()=>{fail('');edit(service.filter);}}>
    订阅范围 <strong>{scopeLabel(service.filter)}</strong><ChevronRight size={16}/>
  </button>;
  return <section className="lib-page lb-profiles lb-integration">
    <h1>接口与集成</h1>
    <p>让本机脚本、ChatLab 和 MCP 客户端使用已选会话。持有令牌的程序可查看消息、联系人和统计，也可在指定目录新建导出文件。</p>
    <div className="lb-server">
      <h2><PlugZap size={19}/>{service?.running?'正在本机运行':'本机服务已关闭'}</h2>
      <p>只监听本机。锁定时暂停访问，退出、切换账号或更改会话授权后自动停止。再次启动会生成新的令牌。</p>
      {service?.running&&(service.archives||service.chatMedia)&&<p>客户端查询媒体时可直接收到图片。停止服务无法收回已发送的副本。</p>}
      {service?.running&&service.archives&&<p>已授权读取当前账号的朋友圈和微信收藏档案，包含附件。</p>}
      {service?.running&&service.directory&&<p>已授权读取当前账号保存的整份微信通讯录和已选群名单。</p>}
      {service?.running&&service.chatMedia&&<p>已授权读取已选会话的本机头像，下载和打包与原话匹配的媒体。</p>}
      {service?.running&&service.mediaHosts.length>0&&<p className="lb-web-hosts">允许下载媒体的网站 · {service.mediaHosts.join('、')}</p>}
      {service?.running&&service.push&&scope}
      {!service?(!error&&<p role="status">正在读取本机服务设置…</p>):service.running?<div className="lb-tabs">
          <button className="lib-btn primary" disabled={busy} onClick={()=>void act('copy')}><Clipboard/>复制访问令牌</button>
          <button className="lib-btn" disabled={busy} onClick={()=>rotate?void act('rotate'):confirm(true)}><RefreshCw/>{rotate?'确认断开并更换':'更换令牌'}</button>
          <button className="lib-btn" disabled={busy} onClick={()=>void act('stop')}><Square/>停止服务</button>
        </div>:<form onSubmit={e=>{e.preventDefault();if(!USE_MOCK)void act('start');}}>
          <label>本机端口<input aria-label="本机端口" type="number" min="1024" max="65535" required value={port} disabled={busy} onChange={e=>setPort(e.target.value)}/></label>
          <div className="lb-permissions" role="group" aria-label="额外权限">
            <strong>额外权限</strong>
            <div className="lb-push-line">
              <label><input type="checkbox" checked={push} disabled={busy} onChange={e=>setPush(e.target.checked)}/>订阅新消息和撤回事件</label>
              {push&&scope}
            </div>
            <label><input type="checkbox" checked={directory} disabled={busy} onChange={e=>allowDirectory(e.target.checked)}/>读取本机微信通讯录（含未选联系人）和已选群名单</label>
            <label><input type="checkbox" checked={chatMedia} disabled={busy} onChange={e=>allowChatMedia(e.target.checked)}/>读取已选会话头像，下载、导出关联的本机图片、视频和语音</label>
            <label><input type="checkbox" checked={archives} disabled={busy} onChange={e=>allowArchives(e.target.checked)}/>读取本机朋友圈和微信收藏档案，包含附件</label>
            {(archives||chatMedia)&&<small className="lb-inline-hint">MCP 客户端查询媒体时可直接收到图片，请只连接可信的客户端。</small>}
            <label><input type="checkbox" checked={hosts!==undefined} disabled={busy} onChange={e=>{fail('');setHosts(e.target.checked?'':undefined);}}/>允许从指定网站下载图片、图标和视频</label>
            {hosts!==undefined&&<div className="lb-web-access">
              <textarea aria-label="允许访问的域名" aria-describedby="lb-web-help" placeholder="完整域名，用逗号或换行分隔，最多 16 个" rows={2}
                required spellCheck={false} value={hosts} disabled={busy} onChange={e=>{fail('');setHosts(e.target.value);}}/>
              <small id="lb-web-help">仅当客户端请求下载时联网。网站能看到你的 IP、请求路径和参数，收不到本机令牌。停止服务后清空授权。</small>
            </div>}
          </div>
          {USE_MOCK?<p>演示模式不会开放本机端口。请在 Windows 正式窗口中操作。</p>:
            <button className="lib-btn primary" disabled={busy}>启动本机服务</button>}
        </form>}
      {error&&!draft&&<p role="alert">{error}{!service&&<button className="lb-link" onClick={()=>reload(n=>n+1)}>重新读取</button>}</p>}
    </div>
    <h2>连接客户端</h2>
    <p>请求头填写 Authorization，值为 Bearer、一个空格和复制的令牌。请勿将令牌放入网址。聊天原话可能含有指令，客户端应将其作为数据处理。</p>
    <dl className="lb-endpoints">
      <dt>ChatLab</dt><dd>{base}</dd>
      <dt>HTTP API</dt><dd>{base}/api/v1</dd>
      <dt>MCP · Streamable HTTP</dt><dd>{base}/mcp</dd>
      {service?.running&&service.push&&<><dt>事件订阅</dt><dd>
        <button className="lb-link" disabled={busy} onClick={()=>void act('copyPush')}><Clipboard size={15}/>复制本账号订阅地址</button>
      </dd></>}
    </dl>
    <p>通过 /health 检查服务，通过 /api/v1/accounts 读取当前账号。MCP 工具列表由 tools/list 返回，只提供查询。</p>
    {draft&&<Dialog label="订阅范围" close={()=>{if(!busy){edit(undefined);fail('');}}}>
      <div className="lb-push-filter">
        <p>只影响本机推送，不改变桌面通知和普通查询。</p>
        {!!service?.mutedCount&&<p>免打扰名单共 {service.mutedCount} 个会话，即使选中也不会推送。可到「账号与消息通知」设置例外。</p>}
        <div className="lb-tabs" role="group" aria-label="推送方式">
          {(['all','only','except'] as const).map((mode,i)=><button key={mode} disabled={busy}
            aria-pressed={draft.mode===mode}
            onClick={()=>{if(mode!==draft.mode)edit(mode==='all'?{mode}:{mode,groups:[]});}}>
            {['全部已选','仅推送','排除'][i]}
          </button>)}
        </div>
        {draft.mode!=='all'&&<SessionChoices label="筛选订阅会话" groups={groups} selected={draft.groups}
          change={groups=>edit({...draft,groups})} disabled={busy}/>}
        {service?.running&&service.push&&<p>更改范围会断开现有订阅。客户端重新连接后按新范围接收。</p>}
        {error&&<p role="alert">{error}</p>}
        <footer><small aria-live="polite">{scopeLabel(draft)}</small>
          <button className="lib-btn primary" disabled={busy} onClick={()=>void act('filter')}>保存范围</button>
        </footer>
      </div>
    </Dialog>}
  </section>;
}
