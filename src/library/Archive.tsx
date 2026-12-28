import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Aperture, ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Download, FolderOpen, Heart, Image, ListPlus, MessageCircle, Play, Search, Star, Trash2, X } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { readableError } from './libraryModel';
import { VoiceReview, type Clip } from './VoiceReview';
import { archiveTitles, monthDays, shiftMonth, type ArchiveMedia, type ArchiveQuery, type ArchiveSection, type Feed } from './archiveModel';
import './archive.css';

interface Props{section:ArchiveSection;back?:()=>void;notify:(s:string)=>void;embedded?:boolean;entryId?:string}
const icons={favorites:Star,moments:Aperture,media:Image};
function Dialog({label,children,close,large}:{label:string;children:ReactNode;close:()=>void;large?:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close();},[]);
  return <dialog ref={ref} aria-label={label} className={'lb-dialog arc-dialog'+(large?' arc-wide':'')} onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===ref.current)close();}}>
    <div><header><h2>{label}</h2><button aria-label="关闭" className="lb-icon" onClick={close}><X/></button></header>{children}</div>
  </dialog>;
}
function Preview({file,open}:{file:ArchiveMedia;open?:()=>void}){
  const [url,setUrl]=useState('');
  const [failure,fail]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  const picture=file.mime.startsWith('image/');
  const audio=file.mime.startsWith('audio/');
  const thumb=!!open;
  useEffect(()=>{
    if(thumb&&(!picture||file.size>5*1024*1024))return;
    let disposed=false, link='';
    const observer=new IntersectionObserver(([e])=>{
      if(!e?.isIntersecting||disposed)return;
      observer.disconnect();
      void invokeCmd('library_media',{handle:file.handle}).then(data=>{
        if(disposed)return;
        link=URL.createObjectURL(new Blob([data],{type:file.mime}));setUrl(link);
      }).catch(()=>{if(!disposed)fail(true);});
    });
    observer.observe(box.current!);
    return ()=>{disposed=true;observer.disconnect();if(link)URL.revokeObjectURL(link);};
  },[file.handle,file.mime,file.size,picture,thumb]);
  const label=picture?'图片':audio?'语音':'视频';
  return <div className="arc-preview" ref={box}>
    {thumb?<button onClick={open} aria-label={'查看'+label}>{url&&!failure?<img src={url} alt="" onError={()=>fail(true)}/>:<>{picture?<Image/>:<Play/>}{label}</>}</button>:
      failure?<p role="alert">系统暂时无法预览此附件，可导出后使用本机播放器查看。</p>:!url?<p>正在读取…</p>:
      picture?<img src={url} alt="大图" onError={()=>fail(true)}/>:audio?<audio src={url} controls onError={()=>fail(true)}/>:<video src={url} controls onError={()=>fail(true)}/>}
  </div>;
}

export function Archive(props:Props){
  const [section,setSection]=useState(props.section);
  return <>
    {props.embedded&&<div className="lb-tabs">{(Object.keys(archiveTitles) as ArchiveSection[]).map(s=><button key={s} aria-pressed={section===s} onClick={()=>setSection(s)}>{archiveTitles[s]}</button>)}</div>}
    <Timeline {...props} key={section} section={section}/>
  </>;
}
function Timeline({section,back,notify,embedded,entryId}:Props){
  const [query,setQuery]=useState<ArchiveQuery>({entryId});
  const [feed,setFeed]=useState<Feed>();
  const [month,setMonth]=useState('');
  const [format,choose]=useState('html');
  const [includeMedia,pack]=useState(true);
  const [revision,reload]=useState(0);
  const [error,fail]=useState('');
  const [pending,wait]=useState(false);
  const [busy,setBusy]=useState(false);
  const [dialog,show]=useState<'import'|'export'|'clear'|'task'>();
  const [title,edit]=useState('');
  const [viewer,view]=useState<{files:ArchiveMedia[];index:number}>();
  const [voices,review]=useState<Clip[]>();
  const pendingVoices=feed?.items.flatMap(e=>e.media.filter(m=>m.mime.startsWith('audio/')&&!m.transcript)
    .map(file=>({file,label:e.author+' · '+e.day}))).slice(0,8)??[];
  const page=useRef<HTMLElement>(null);
  const moments=section==='moments', label=archiveTitles[section], Icon=icons[section];
  const patch=(q:ArchiveQuery)=>setQuery(v=>({...v,offset:0,...q}));
  const offset=query.offset??0;
  const active=!!(query.entryId||query.keyword||query.username||query.from||query.to);
  const invalid=!!(query.from&&query.to&&query.from>query.to);
  const close=()=>{if(!busy)show(undefined);};
  useEffect(()=>{
    let live=true;
    fail('');
    if(invalid){wait(false);return;}
    wait(true);
    const timer=window.setTimeout(()=>{
      void invokeCmd('library_archive',{action:'list',section,query}).then(f=>{
        if(!live||!f||!('items' in f))return;
        setFeed(f);
        const newest=Object.keys(f.days).sort().at(-1);
        setMonth(m=>m||newest?.slice(0,7)||new Date().toISOString().slice(0,7));
        if(page.current)page.current.scrollTop=0;
      }).catch(e=>{if(live){fail(readableError(e));setFeed(undefined);}}).finally(()=>{if(live)wait(false);});
    },query.keyword?180:0);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[query,section,revision,invalid]);
  async function confirm(){
    if(busy||!dialog)return;
    setBusy(true);fail('');
    try{
      if(dialog==='task'){
        await invokeCmd('todo_create_manual',{title:title.trim()});
        notify('已加入待办清单');
      }else{
        const r=await invokeCmd('library_archive',{section,action:dialog,query:{...query,format,includeMedia}},600000);
        if(!r||'items' in r)return;
        notify(USE_MOCK?'演示操作，未读写本机文件':dialog==='export'?'已导出 '+r.count+' 条 · '+r.name:dialog==='clear'?'已清除本机档案':'已添加 '+r.added+' 条，更新 '+(r.count-(r.added??0))+' 条'+(r.missing?' · '+r.missing+' 件媒体未随附或格式不支持':''));
        if(dialog!=='export'){setQuery({});setMonth('');reload(n=>n+1);}
      }
      show(undefined);
    }catch(e){fail(readableError(e));}
    finally{setBusy(false);}
  }
  const action=(name:typeof dialog)=>{fail('');show(name);};
  const controls=<>
    {pendingVoices.length>1&&<button className="lib-btn" disabled={pending} title="本页未转写语音，每次最多 8 段" onClick={()=>review(pendingVoices)}>批量转写 {pendingVoices.length} 段</button>}
    <button className="lib-btn" onClick={()=>action('import')}><FolderOpen/>添加档案</button>
    <button className="lib-btn primary" disabled={!feed?.count||invalid||pending} onClick={()=>action('export')}><Download/>导出{feed?.count?' '+feed.count+' 条':''}</button>
    {!!feed?.total&&<button aria-label="清除本机档案" title="清除本机档案" className="lb-icon" onClick={()=>action('clear')}><Trash2/></button>}
  </>;
  return <section ref={page} className={embedded?'arc':'lib-page arc'}>
    <header className="arc-head">{back&&<button aria-label="返回" onClick={back} className="lb-icon"><ArrowLeft/></button>}
      <div>{!embedded&&<h1>{label}</h1>}<small>本机档案{feed?.total?' · 共 '+feed.total+' 条':''} · 仅显示主动添加的内容</small></div>
      {!!feed?.total&&controls}
    </header>
    {!!feed?.total&&<div className="lb-filters">
      <label className="lb-find"><Search/><input aria-label="检索档案" placeholder={moments?'搜索动态、点赞或评论':'搜索档案'} value={query.keyword||''} onChange={e=>patch({keyword:e.target.value})}/></label>
      <select aria-label="筛选作者" value={query.username||''} onChange={e=>{setMonth('');patch({username:e.target.value,from:'',to:''});}}><option value="">全部{section==='media'?'来源':'作者'}</option>{Object.entries(feed.authors).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select>
      <div className="lb-dates"><input type="date" aria-label="档案起始日" value={query.from||''} onChange={e=>{patch({from:e.target.value});setMonth(e.target.value.slice(0,7));}}/>至<input aria-label="档案结束日" type="date" value={query.to||''} onChange={e=>patch({to:e.target.value})}/></div>
      {active&&<button className="lb-link" onClick={()=>{setQuery({});setMonth('');}}>{query.entryId?'查看全部动态':'重置'}</button>}
    </div>}
    {error&&!dialog&&<p role="alert">{error} <button className="lb-link" onClick={()=>reload(n=>n+1)}>重试</button></p>}
    {invalid?<p role="alert">开始日期不能晚于结束日期</p>:!feed?pending&&<p role="status">正在读取…</p>:!feed.total?
      <div className="lb-empty arc-blank"><Icon size={40}/><h2>在这里整理{label}</h2>
        <p>{moments?'按日期重温动态，搜索好友、点赞和评论。':section==='favorites'?'把笔记、链接和聊天收藏留在本机。':'一起浏览照片、视频和语音，查看随附的转写文字。'}</p>
        <button className="lib-btn primary" onClick={()=>action('import')}><FolderOpen/>添加档案</button>
        <small>支持 JSON 和含媒体的 ZIP，不会改动微信。</small>
      </div>:
      <div className={'arc-layout'+(moments?'':' arc-single')} aria-busy={pending}>
        {moments&&month&&<aside className="arc-calendar">
          <header><button className="lb-icon" aria-label="上个月" onClick={()=>setMonth(shiftMonth(month,-1))}><ChevronLeft/></button><b>{month.replace('-',' 年 ')} 月</b><button className="lb-icon" aria-label="下个月" onClick={()=>setMonth(shiftMonth(month,1))}><ChevronRight/></button></header>
          <div>{Array.from('一二三四五六日').map(c=><small key={c}>{c}</small>)}
            {monthDays(month).map((day,i)=>day?<button key={day} disabled={!feed.days[day]} title={day+' · '+(feed.days[day]||0)+' 条'} aria-pressed={day===query.from&&day===query.to}
              onClick={()=>patch(day===query.from&&day===query.to?{from:'',to:''}:{from:day,to:day})}>{Number(day.slice(-2))}{!!feed.days[day]&&<sup>{feed.days[day]}</sup>}</button>:<span key={i}/>)}</div>
          <footer><CalendarDays size={15}/>{Object.entries(feed.days).reduce((n,[d,k])=>n+(d.startsWith(month)?k:0),0)} 条动态</footer>
        </aside>}
        <div className="arc-list">
          {!feed.count&&<div className="lb-empty"><Icon/><h3>没有符合条件的记录</h3><button className="lb-link" onClick={()=>{setQuery({});setMonth('');}}>查看全部</button></div>}
          {feed.items.map(e=><article key={e.id} className="arc-entry">
            <header><i className="lb-avatar">{Array.from(e.author)[0]}</i>
              <div><button className="arc-author" onClick={()=>patch({username:e.username})}>{e.author}</button>
                <small>{e.day} · {new Date(e.timestamp*1000).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})}{e.kind&&!/^\d+$/.test(e.kind)?' · '+e.kind:''}</small></div>
              <button title="转为待办" className="lb-icon" aria-label="从档案添加待办" onClick={()=>{edit((e.media.find(m=>m.transcript)?.transcript||e.text||'查看'+e.author+'的'+label).slice(0,100));action('task');}}><ListPlus/></button></header>
            {e.text&&<p>{e.text}</p>}
            {e.media.length>0&&<div className="arc-grid">{e.media.map((m,index)=><Preview file={m} key={m.handle} open={()=>view({files:e.media,index})}/>)}</div>}
            {e.media.map((file,i)=>file.mime.startsWith('audio/')&&<div className="arc-written" key={file.handle}>
              {file.transcript&&<p>{file.transcript}</p>}
              <button className="lb-link" onClick={()=>review([{file,label:e.author+' · '+e.day}])}>
                {file.transcript?'校对转写':'语音转文字'}{e.media.length>1?' · 附件 '+(i+1):''}</button>
            </div>)}
            {!!e.missing&&<small>{e.missing} 件媒体未随附或格式不支持</small>}
            {!!(e.likes.length||e.comments.length)&&<aside>{!!e.likes.length&&<p><Heart/>{e.likes.join('、')}</p>}{e.comments.map((comment,i)=><p key={i}><MessageCircle/>{comment}</p>)}</aside>}
          </article>)}
          {(offset>0||offset+30<feed.count)&&<footer><button className="lib-btn" disabled={!offset||pending} onClick={()=>patch({offset:offset-30})}>上一页</button>{offset/30+1} / {Math.ceil(feed.count/30)}<button className="lib-btn" disabled={offset+30>=feed.count||pending} onClick={()=>patch({offset:offset+30})}>下一页</button></footer>}
        </div>
      </div>}
    {dialog&&<Dialog label={dialog==='task'?'加入待办清单':dialog==='export'?'导出'+label:dialog==='clear'?'清除本机档案':'添加'+label+'档案'} close={close}>
      <form onSubmit={e=>{e.preventDefault();void confirm();}}>
        {dialog==='import'?<>
          <p>所选资料将保存在当前账号下。相同编号会更新，其他记录保留。仅选择自己有权处理的文件。</p>
          <small>一份 JSON 或根目录含一份 JSON 的 ZIP。每条需包含时间、{section==='favorites'?'':'作者、'}正文或媒体。{section==='media'?'支持含 mediaPath 的 ChatLab JSON。':''}只读取包内附件，不访问外部链接。档案不进入 AI 或待办备份。</small>
        </>:dialog==='clear'?<p>将移除当前账号下全部 {feed?.total} 条{label}档案和所附媒体，包含筛选范围以外的记录。原文件、微信和已建待办不受影响。</p>:
          dialog==='task'?<label>待办标题<input autoFocus value={title} maxLength={100} onChange={e=>edit(e.target.value)}/></label>:<>
            <p>保存当前筛选结果，共 {feed?.count} 条，包含所有分页。</p>
            <label>文件格式<select value={format} onChange={e=>choose(e.target.value)}><option value="html">HTML 网页</option><option value="json">JSON</option><option value="md">Markdown</option><option value="txt">TXT 纯文本</option></select></label>
            <label className="arc-check"><input type="checkbox" checked={includeMedia} onChange={e=>pack(e.target.checked)}/>有附件时打包为 ZIP</label></>}
        {error&&<p role="alert">{error}</p>}
        <button type="submit" className="lib-btn primary" disabled={busy||dialog==='task'&&!title.trim()}>{busy?'处理中…':dialog==='export'?'选择导出目录':dialog==='task'?'加入待办':dialog==='clear'?'确认清除':'选择文件并添加'}</button>
      </form>
    </Dialog>}
    {voices&&<Dialog label="语音转文字" close={()=>review(undefined)}>
      <VoiceReview clips={voices} section={section} changed={()=>reload(n=>n+1)} player={file=><Preview file={file}/>}/>
    </Dialog>}
    {viewer&&<Dialog large label={'媒体预览 · '+(viewer.index+1)+' / '+viewer.files.length} close={()=>view(undefined)}>
      <Preview file={viewer.files[viewer.index]!} key={viewer.index}/>
      {viewer.files.length>1&&<footer><button className="lib-btn" disabled={!viewer.index} onClick={()=>view({...viewer,index:viewer.index-1})}>上一项</button>
      <button className="lib-btn" disabled={viewer.index===viewer.files.length-1} onClick={()=>view({...viewer,index:viewer.index+1})}>下一项</button></footer>}
    </Dialog>}
  </section>;
}
