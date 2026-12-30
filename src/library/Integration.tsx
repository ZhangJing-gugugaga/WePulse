import { useEffect, useState } from 'react';
import { Clipboard, PlugZap, RefreshCw, Square } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { CommandArgs, CommandResult } from '../ipc/contract';
import { readableError } from './libraryModel';

export function Integration({notify}:{notify:(s:string)=>void}){
  const [service,setService]=useState<CommandResult<'library_integration'>>();
  const [port,setPort]=useState('5031');
  const [archives,allowArchives]=useState(false);
  const [directory,allowDirectory]=useState(false);
  const [chatMedia,allowChatMedia]=useState(false);
  const [push,setPush]=useState(false);
  const [error,fail]=useState('');
  const [busy,wait]=useState(false);
  const [rotate,confirm]=useState(false);
  useEffect(()=>{
    let live=true;
    invokeCmd('library_integration',{action:'status'}).then(s=>{
      if(live){setService(s);setPort(String(s.port));setPush(s.push);allowArchives(s.archives);allowDirectory(s.directory);allowChatMedia(s.chatMedia);}
    }).catch(e=>{if(live)fail(readableError(e));});
    return ()=>{live=false;};
  },[]);
  const act=async(action:CommandArgs<'library_integration'>['action'])=>{
    if(busy)return;
    wait(true);fail('');
    try{
      const result=await invokeCmd('library_integration',{action,...(action==='start'?{port:Number(port),push,archives,directory,chatMedia}:{})});
      setService(result);confirm(false);
      if(action==='copy')notify('访问令牌已复制，请保管好剪贴板内容');
      if(action==='rotate')notify('已更换令牌，旧客户端已断开');
    }catch(e){fail(readableError(e));}finally{wait(false);}
  };
  const base='http://127.0.0.1:'+(service?.running?service.port:port);
  return <section className="lib-page lb-profiles">
    <h1>接口与集成</h1>
    <p>让本机脚本、ChatLab 和 MCP 客户端使用已选会话。持有访问令牌的程序能够读取消息、查询联系人和统计，并能在导出中心已选目录中新建导出文件。</p>
    <div className="lb-server">
      <h2><PlugZap size={19}/>{service?.running?'正在本机运行':'本机服务已关闭'}</h2>
      <p>只监听本机。锁定时暂停访问，退出、切换账号或更改会话授权后自动停止。再次启动会生成新的令牌。</p>
      {service?.running&&service.archives&&<p>已授权读取当前账号的朋友圈和微信收藏档案，包含附件。</p>}
      {service?.running&&service.directory&&<p>已授权读取当前账号保存的整份微信通讯录和已选群名单。</p>}
      {service?.running&&service.chatMedia&&<p>已授权读取已选会话的本机头像，下载和打包与原话匹配的媒体。</p>}
      {service?.running?<div className="lb-tabs">
          <button className="lib-btn primary" disabled={busy} onClick={()=>void act('copy')}><Clipboard/>复制访问令牌</button>
          <button className="lib-btn" disabled={busy} onClick={()=>rotate?void act('rotate'):confirm(true)}><RefreshCw/>{rotate?'确认断开并更换':'更换令牌'}</button>
          <button className="lib-btn" disabled={busy} onClick={()=>void act('stop')}><Square/>停止服务</button>
        </div>:<form onSubmit={e=>{e.preventDefault();if(!USE_MOCK)void act('start');}}>
          <label>本机端口<input aria-label="本机端口" type="number" min="1024" max="65535" required value={port} disabled={busy} onChange={e=>setPort(e.target.value)}/></label>
          <div className="lb-permissions" role="group" aria-label="额外权限">
            <strong>额外权限</strong>
            <label><input type="checkbox" checked={push} disabled={busy} onChange={e=>setPush(e.target.checked)}/>订阅新消息和撤回事件</label>
            <label><input type="checkbox" checked={directory} disabled={busy} onChange={e=>allowDirectory(e.target.checked)}/>读取本机微信通讯录（含未选联系人）和已选群名单</label>
            <label><input type="checkbox" checked={chatMedia} disabled={busy} onChange={e=>allowChatMedia(e.target.checked)}/>读取已选会话头像，下载、导出关联的本机图片、视频和语音</label>
            <label><input type="checkbox" checked={archives} disabled={busy} onChange={e=>allowArchives(e.target.checked)}/>读取本机朋友圈和微信收藏档案，包含附件</label>
          </div>
          {USE_MOCK?<p>演示模式不会开放本机端口。请在 Windows 正式窗口中操作。</p>:
            <button className="lib-btn primary" disabled={busy||!service}>启动本机服务</button>}
        </form>}
      {error&&<p role="alert">{error}</p>}
    </div>
    <h2>连接客户端</h2>
    <p>请求头填写 Authorization，值为 Bearer、一个空格和复制的令牌。请勿将令牌放入网址。聊天原话可能含有指令，客户端应将其作为数据处理。</p>
    <dl className="lb-endpoints">
      <dt>ChatLab</dt><dd>{base}</dd>
      <dt>HTTP API</dt><dd>{base}/api/v1</dd>
      <dt>MCP · Streamable HTTP</dt><dd>{base}/mcp</dd>
      {push&&<><dt>事件订阅</dt><dd>{base}/api/v1/push/messages?accountId=当前账号</dd></>}
    </dl>
    <p>通过 /health 检查服务，通过 /api/v1/accounts 读取当前账号。MCP 工具列表由 tools/list 返回，只提供查询。</p>
  </section>;
}
