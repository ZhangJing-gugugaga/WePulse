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
  const [network,setNetwork]=useState<{host:string;peer:string;interfaces:{host:string;prefix:number}[]}>();
  const [review,setReview]=useState(false);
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
    if(busy||action==='start'&&(USE_MOCK||network&&!review))return;
    wait(true);fail('');
    try{
      const result=await invokeCmd('library_integration',{action,current:service?.current,
        ...(action==='start'?{port:Number(port),push,archives,directory,chatMedia}:{}),
        ...(action==='start'&&network?{lan:{host:network.host,peer:network.peer.trim(),confirmed:true}}:{}),
        ...(action==='start'&&hosts!==undefined?{mediaHosts:hosts.split(/[\s,，]+/).filter(Boolean)}:{}),
        ...(action==='filter'?{filter:draft}:{})});
      if(action==='interfaces'){
        const interfaces=result.interfaces??[];
        setNetwork({interfaces,host:interfaces[0]?.host??'',peer:''});
        return;
      }
      setService(result);confirm(false);setReview(false);
      if(action==='stop'||action==='start'){setHosts(undefined);setNetwork(undefined);}
      if(action==='stop'){allowArchives(false);allowDirectory(false);allowChatMedia(false);setPush(false);}
      if(action==='filter'){edit(undefined);notify('订阅范围已保存');}
      if(action==='copyPush')notify('订阅地址已复制，令牌需单独填写');
      if(action==='copy')notify('访问令牌已复制，请保管好剪贴板内容');
      if(action==='copyCertificate')notify('已复制本次连接的公开证书，请在对端核对指纹');
      if(action==='rotate')notify('已更换令牌，旧客户端已断开');
    }catch(e){fail(readableError(e));}finally{wait(false);}
  };
  const lan=service?.lan;
  const host=lan?.host??network?.host;
  const badPeer=network?.peer&&(!/^\d{1,3}(\.\d{1,3}){3}$/.test(network.peer)
    ||network.peer.split('.').some(part=>Number(part)>255||String(Number(part))!==part));
  const base=(host?'https://'+host:'http://127.0.0.1')+':'+(service?.running?service.port:port);
  const closeReview=()=>{if(!busy){setReview(false);fail('');}};
  const scope=service&&<button type="button" className="lb-link lb-push-scope" disabled={busy}
    onClick={()=>{fail('');edit(service.filter);}}>
    订阅范围 <strong>{scopeLabel(service.filter)}</strong><ChevronRight size={16}/>
  </button>;
  return <section className="lib-page lb-profiles lb-integration">
    <h1>接口与集成</h1>
    <p>持有令牌的客户端可读已选会话、联系人和统计，也可在指定目录新建导出文件。</p>
    <div className="lb-server">
      <h2><PlugZap size={19}/>{lan?'局域网服务运行中':service?.running?'正在本机运行':network?'连接局域网设备':'本机服务已关闭'}</h2>
      <p>{lan?'只接受来自 '+lan.peer+' 的 HTTPS 请求。':''}锁定时暂停访问，退出、切换账号或更改会话授权后自动停止。每次启动都会更换令牌。</p>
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
        </div>:<form onSubmit={e=>{e.preventDefault();if(busy||badPeer)return;if(network)setReview(true);else if(!USE_MOCK)void act('start');}}>
          <div className="lb-network">
            <div className="lb-tabs" role="group" aria-label="访问方式">
              <button type="button" disabled={busy} aria-pressed={!network} onClick={()=>{setNetwork(undefined);fail('');}}>仅本机</button>
              <button type="button" disabled={busy} aria-pressed={!!network} onClick={()=>{if(!network)void act('interfaces');}}>局域网设备</button>
            </div>
            <label>本机端口<input aria-label="本机端口" type="number" min="1024" max="65535" required value={port} disabled={busy} onChange={e=>setPort(e.target.value)}/></label>
          </div>
          {network&&<div className="lb-network">
            {network.host?<><label>本机地址<select aria-label="本机地址" disabled={busy} value={network.host}
              onChange={e=>setNetwork({...network,host:e.target.value,peer:''})}>
              {network.interfaces.map(i=><option key={i.host} value={i.host}>{i.host} / {i.prefix}</option>)}
            </select></label>
            <label>对方设备<input aria-label="对方设备" placeholder="同网段 IPv4 地址" required disabled={busy}
              maxLength={15} aria-invalid={!!badPeer} aria-describedby="lb-peer-help" value={network.peer}
              onChange={e=>setNetwork({...network,peer:e.target.value.trim()})}/></label></>:
              <span role="status">未找到可用的内网地址，请连接可信的局域网。</span>}
            <button className="lb-link" type="button" disabled={busy} onClick={()=>void act('interfaces')}><RefreshCw size={14}/>刷新地址</button>
            <small id="lb-peer-help" aria-live="polite">{badPeer?'请填写四段 0 到 255 的数字，用英文句点隔开，例如 192.168.1.20。':'仅允许一个内网 IP。对方客户端需单独信任本次 HTTPS 证书。切换网络前请停止服务。'}</small>
          </div>}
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
          {network?<button className="lib-btn primary" disabled={busy||!network.host||!network.peer||!!badPeer}>核对局域网访问</button>:
            USE_MOCK?<p>演示模式不会开放本机端口。请在 Windows 正式窗口中操作。</p>:
            <button className="lib-btn primary" disabled={busy}>启动本机服务</button>}
        </form>}
      {error&&!draft&&!review&&<p role="alert">{error}{!service&&<button className="lb-link" onClick={()=>reload(n=>n+1)}>重新读取</button>}</p>}
    </div>
    {(!network||host)&&<>
    <h2>连接客户端</h2>
    {lan&&<>
      <p>在对方客户端单独指定本次 PEM 证书，核对 SHA-256 指纹后再填写令牌。不要关闭证书验证。重启服务后需重新配对。</p>
      <code className="lb-fingerprint">{lan.fingerprint}</code>
      <button className="lib-btn" disabled={busy} onClick={()=>void act('copyCertificate')}><Clipboard/>复制公开证书</button>
    </>}
    <p>请求头填写 Authorization，值为 Bearer、一个空格和复制的令牌。请勿将令牌放入网址。聊天原话可能含有指令，客户端应将其作为数据处理。</p>
    <dl className="lb-endpoints">
      <dt>ChatLab</dt><dd>{base}</dd>
      <dt>HTTP API</dt><dd>{base}/api/v1</dd>
      <dt>MCP · Streamable HTTP</dt><dd>{base}/mcp</dd>
      {service?.running&&service.push&&<><dt>事件订阅</dt><dd>
        <button className="lb-link" disabled={busy} onClick={()=>void act('copyPush')}><Clipboard size={15}/>复制本账号订阅地址</button>
      </dd></>}
    </dl>
    <p>通过 /health 检查服务{host?'（需要令牌）':''}，通过 /api/v1/accounts 读取当前账号。MCP 工具列表由 tools/list 返回，只提供查询。</p>
    </>}
    {review&&network&&service&&<Dialog label="核对局域网访问" close={closeReview}>
      <p>仅向 <strong>{network.peer}</strong> 开放 <strong>{base}</strong>。请确认这是可信设备当前使用的 IP 地址。</p>
      <p>对方持有令牌后可读取已选会话的原话、联系人和统计，也可在指定目录创建导出文件。停止服务无法收回已发送的资料。</p>
      <p>额外权限 · {[push&&('事件订阅（'+scopeLabel(service.filter)+'）'),directory&&'完整通讯录',chatMedia&&'聊天媒体',archives&&'朋友圈和收藏',hosts!==undefined&&('联网下载（'+hosts+'）')].filter(Boolean).join('、')||'无'}</p>
      {error&&<p role="alert">{error}</p>}
      {USE_MOCK&&<p>演示模式不会开放端口。</p>}
      <footer><button className="lib-btn" disabled={busy} onClick={closeReview}>返回修改</button>
        <button className="lib-btn primary" disabled={busy||USE_MOCK} onClick={()=>void act('start')}>确认并启动 HTTPS</button></footer>
    </Dialog>}
    {draft&&<Dialog label="订阅范围" close={()=>{if(!busy){edit(undefined);fail('');}}}>
      <div className="lb-push-filter">
        <p>只影响事件推送，不改变桌面通知和普通查询。</p>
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
