import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen, BookOpenText, ChartNoAxesCombined, CheckCheck, ContactRound, Download, EyeOff, Aperture, FileClock, Images, ListChecks, LockKeyhole, MessageCircle, RefreshCw, Search, Settings2, Sparkles, Star } from 'lucide-react';
import { WindowBar } from '../components/WindowBar';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { listenAll, listenEvent } from '../ipc/events';
import type { ConfigView, GroupView, LibraryConversation } from '../ipc/contract';
import { readableError, type LibraryArea } from './libraryModel';
import { SkinPicker, useLibraryMaterial } from './LibraryAppearance';
import { optionalPages, pageKeys } from '../skins/model';
import { Integration } from './Integration';
import { Profiles } from './Profiles';
import { Security } from './Security';
import { Directory } from './Directory';
import { Chat } from './Chat';
import { TaskList } from './TaskList';
import type { AssistantScope } from './assistantTypes';
import './library.css';
import './materials.css';

const Archive=lazy(()=>import('./Archive').then(m=>({default:m.Archive})));
const Analytics=lazy(()=>import('./Analytics').then(m=>({default:m.Analytics})));
const Assistant=lazy(()=>import('./Assistant').then(m=>({default:m.Assistant})));
const ExportCenter=lazy(()=>import('./ExportCenter').then(m=>({default:m.ExportCenter})));

const pageIcons = {search:Search,contacts:ContactRound,saved:Star,media:Images,moments:Aperture,records:FileClock,
  analytics:ChartNoAxesCombined,report:BookOpenText,assistant:Sparkles,export:Download,security:LockKeyhole};
const areas = [['tasks','待办清单',ListChecks],['chats','聊天记录',MessageCircle],
  ...pageKeys.map(k=>[k,optionalPages[k],pageIcons[k]] as const)] as const;

type Snapshot = {config:ConfigView; catalog:LibraryConversation[]; groups:GroupView[]};
type Jump = {area:LibraryArea; group?:string; anchor?:number; serial:number;entryId?:string;keyword?:string;searches?:boolean;summary?:AssistantScope};

export default function Library(){
  const [snapshot,setSnapshot]=useState<Snapshot>();
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const [veil,setVeil]=useState(false);
  const [slim,setSlim]=useState(false);
  const [destination,setDestination]=useState<Jump>({area:'chats',serial:0});
  const [notice,setNotice]=useState('');
  const [noticeId,setNoticeId]=useState<number>();
  const [busy,setBusy]=useState(false);
  const request=useRef(0);
  const timer=useRef<number|undefined>(undefined);
  useEffect(()=>{
    window.clearTimeout(timer.current);
    setNotice('');
  },[destination]);
  const notify=useCallback((s:string)=>{
    setNotice(s); window.clearTimeout(timer.current);
    timer.current=window.setTimeout(()=>setNotice(''),3500);
  },[]);
  const go=useCallback((area:LibraryArea,group?:string,anchor?:number)=>{
    setDestination(old=>({area,group,anchor,serial:old.serial+1}));
  },[]);
  const locate=useCallback((id:number)=>go('chats',undefined,id),[go]);
  useEffect(()=>{
    let live=true;
    const receive=async()=>{
      try{
        const id=await invokeCmd('library_notice',{});
        if(!live||id==null)return;
        // 正在校对、编辑或配置时，不卸载当前页面。
        if(document.querySelector('dialog[open],.lb-main textarea,.lb-main input:focus,.ex-page,.lb-profiles')){
          setNoticeId(id);
        }else{
          setNoticeId(undefined);
          locate(id);
        }
      }catch(e){if(live)notify(readableError(e));}
    };
    // 先订阅再领取，主窗口由点击首次创建时也能收到定位。
    const off=listenEvent('wp://message-notice',receive,receive);
    return ()=>{live=false;off();};
  },[locate,notify]);
  const openRecord=(view:'moments'|'search'|'searches'|'files',value?:string,group?:string)=>setDestination(old=>({
    area:view==='searches'?'records':view,group,serial:old.serial+1,searches:view==='searches',
    entryId:view==='moments'||view==='files'?value:undefined,keyword:view==='search'?value:undefined,
  }));
  const reload=useCallback(async (clear=false)=>{
    const current=++request.current;
    if(clear){setSnapshot(undefined);setNoticeId(undefined);go('chats');}
    setBusy(true);
    try {
      const config = await invokeCmd('cfg_get',{});
      const catalog = await invokeCmd('library_catalog',{});
      if(request.current!==current) return;
      const available = new Set(catalog.map(g=>g.id));
      const groups=config.groups.filter(g=>available.has(g.id)&&g.selected&&!g.paused&&!['paused','intelOnly'].includes(g.policy));
      setSnapshot({config,catalog,groups});setRevision(v=>v+1);setError('');
    } catch(e){
      if(request.current===current){setError(readableError(e)); setSnapshot(undefined);}
    } finally {if(request.current===current) setBusy(false);}
  },[go]);
  useEffect(()=>{
    void reload();
    const dispose=listenAll({
      'wp://read-finished':()=>void reload(),
      'wp://todos-changed':({reason})=>['scope','groupRemoved','account'].includes(reason)?void reload(true):setRevision(v=>v+1),
      'wp://settings-changed':()=>void reload(),
      'wp://conn-changed':()=>void reload(),
    });
    return ()=>{dispose();request.current++;window.clearTimeout(timer.current);};
  },[reload]);
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.ctrlKey&&event.shiftKey&&event.code==='KeyH'){event.preventDefault();setVeil(v=>!v);}
      if(event.ctrlKey&&event.shiftKey&&event.code==='KeyL'){
        event.preventDefault();
        void invokeCmd('app_lock',{action:'status'}).then(s=>{
          if(s.enabled)return invokeCmd('app_lock',{action:'lock'}).then(()=>{});
          setVeil(false);go('security');
        }).catch(e=>notify(readableError(e)));
      }
      if(!veil && event.ctrlKey&&event.code==='KeyK'&&!event.defaultPrevented){
        event.preventDefault();
        if(!event.isComposing&&!document.querySelector('dialog[open]'))go('search');
      }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[go,veil,notify]);
  const {area,group,anchor,serial}=destination;
  const openSettings=(section:string)=>void invokeCmd('settings_open',{section}).catch(e=>notify(readableError(e)));
  const openPanel=()=>void invokeCmd('island_show_panel',{}).catch(e=>notify(readableError(e)));
  const groups=snapshot?.groups??[];
  const name=snapshot?.config.account?.maskedId;
  const still=snapshot?.config.display.reduceMotion===true;
  const {root,rim,glass,hiddenPages}=useLibraryMaterial(still,veil);
  return <div ref={root} className={glass?'library-root lb-glass':'library-root'} data-compact={slim} data-still={still}>
    {!veil&&<div className="lb-material" aria-hidden="true"/>}
    {glass&&<canvas aria-hidden="true" className="lb-glint" ref={rim}/>}
    <WindowBar title={veil?'隐私模式':'微信与待办'}>
      {!veil&&<button className="wp-fold-nav" onClick={()=>setSlim(v=>!v)} aria-label={slim?'展开导航':'收起导航'} title={slim?'展开导航':'收起导航'}>
        {slim?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}
      </button>}
    </WindowBar>
    {veil?<section className="lb-empty"><EyeOff size={34}/><h2>已隐藏窗口内容</h2><button className="lib-btn primary" onClick={()=>setVeil(false)}>恢复显示</button><small>Ctrl + Shift + H</small></section>:<>
    <aside className="lb-rail">
      <nav aria-label="主导航">{areas.filter(([id])=>id==='tasks'||id==='chats'||!hiddenPages.includes(id)).map(([id,label,Icon])=><button key={id} title={label+(id==='search'?'  Ctrl + K':'')} aria-label={label}
        aria-current={area===id?'page':undefined} onClick={()=>go(id)}><Icon/><span>{label}</span>{id==='search'&&<kbd>Ctrl K</kbd>}</button>)}</nav>
      <footer>
        <button aria-label="打开桌面清单" title="打开桌面清单" onClick={openPanel}><CheckCheck/><span>桌面清单</span></button>
        <button aria-label="隐私模式" title="隐私模式  Ctrl + Shift + H" onClick={()=>setVeil(true)}><EyeOff/><span>隐私模式</span></button>
        <SkinPicker settings={()=>openSettings('display')}/>
        <button aria-label="设置" title="设置" onClick={()=>openSettings('display')}><Settings2/><span>设置</span></button>
        <button title="账号与消息通知" className="lb-identity" onClick={()=>go('profiles')} aria-label="账号与消息通知"><i>{USE_MOCK?'演':name?'微':'本'}</i><span>{USE_MOCK?'演示数据':name||'本机清单'}</span></button>
      </footer>
    </aside>
    <main className="lb-main" key={area + ':' +serial}>
      {error?<section className="lb-empty" role="alert"><h2>资料暂时不可用</h2><p>{error}</p><button className="lib-btn" onClick={()=>void reload()}>重试</button></section>:
      !snapshot?<Loading/>:<Suspense fallback={<Loading/>}>
        {area==='moments'||area==='favorites'||area==='files'?<Archive onMediaChanged={()=>void reload()} section={area==='files'?'media':area} entryId={destination.entryId} locate={locate} notify={notify} back={area==='favorites'?()=>go('saved'):area==='files'?()=>go('media'):undefined}/>:
          area==='tasks'?<TaskList onMessage={locate} notify={notify} revision={revision}/>:
          area==='analytics'||area==='report'?<Analytics revision={revision} groups={groups} initialGroup={group} report={area==='report'} onMessage={locate} notify={notify}/>:
          area==='assistant'?<Assistant key={JSON.stringify([snapshot.config.advanced, snapshot.config.privacy,
            snapshot.config.usage.capDailyCalls, snapshot.config.usage.capMonthlyCalls])}
            groups={groups} initialGroup={group} summaryScope={destination.summary} onMessage={locate}/>:
          area==='contacts'||area==='records'?<Directory revision={revision} initial={group} records={area==='records'} searches={destination.searches} openRecord={openRecord} groups={groups} notify={notify} locate={(g,id)=>go('chats',g,id)}/>:
          area==='integration'?<Integration groups={groups} notify={notify}/>:
          area==='profiles'?<Profiles integration={()=>go('integration')} groups={groups} notify={notify} settings={()=>openSettings('wechat')}/>:
          area==='security'?<Security notify={notify}/>:
          area==='export'?<ExportCenter onMediaChanged={()=>void reload()} groups={groups} initialGroup={group} revision={revision} notify={notify} openRecord={openRecord} locate={(g,id)=>go('chats',g,id)}/>:
          <Chat {...{area,group,anchor,go,notify,revision,busy}} initialKeyword={destination.keyword} history={()=>openRecord('searches')} media={id=>openRecord('files',id)}
            summarize={summary=>setDestination(old=>({area:'assistant',serial:old.serial+1,summary,group:summary.groupIds[0]}))}
            catalog={snapshot.catalog} groups={groups} refresh={()=>void reload()} settings={()=>openSettings('wechat')}/>}
      </Suspense>}
    </main>
    {notice?<div role="status" className="lb-notice" onClick={()=>setNotice('')}>{notice}</div>:noticeId!=null&&
      <div className="lb-notice lb-notice-actions">
        <button onClick={()=>{setNoticeId(undefined);locate(noticeId);}}>查看通知原话</button>
        <button onClick={()=>setNoticeId(undefined)}>忽略</button>
      </div>}
    </>}
  </div>;
}

function Loading(){return <div className="lb-empty" role="status"><RefreshCw className="lb-spinning" size={19}/>正在打开…</div>;}
