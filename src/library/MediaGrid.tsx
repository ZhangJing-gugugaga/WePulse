import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CircleDot, Download, Ellipsis, FileSpreadsheet, FileText, Image, Pause, Play, Presentation, Volume2, VolumeX, X } from 'lucide-react';
import { mediaSlides } from './archiveModel';
import { invokeCmd } from '../ipc/client';
import type { ArchiveMedia, ArchiveSection } from './archiveModel';
import { readableError } from './libraryModel';
import './archive.css';

export function Dialog({label,children,close,large,step}:{label:string;children:ReactNode;close:()=>void;large?:boolean;step?:(dir:number)=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const d=ref.current!;
    document.querySelectorAll<HTMLAudioElement>('.arc-audio audio').forEach(el=>el.pause());
    d.showModal();
    return ()=>d.close();
  },[]);
  useEffect(()=>{
    if(!step)return;
    // 切换媒体后原按钮可能随之卸载，焦点暂时落到页面也应能继续翻页。
    const key=(e:KeyboardEvent)=>{
      if(!ref.current?.open||e.defaultPrevented||e.target instanceof HTMLMediaElement||e.target instanceof HTMLInputElement||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();step(e.key==='ArrowLeft'?-1:1);
      }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[step]);
  return <dialog ref={ref} aria-label={label} className={'lb-dialog arc-dialog'+(large?' arc-wide':'')}
    onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===ref.current)close();}}>
    <div><header><h2>{label}</h2><button aria-label="关闭" className="lb-icon" onClick={close}><X/></button></header>{children}</div>
  </dialog>;
}
function pauseOthers(el:HTMLAudioElement){
  document.querySelectorAll('audio').forEach(other=>{if(other!==el)other.pause();});
}

function VoiceButton({file,open,messageId}:{file:ArchiveMedia;open:()=>void;messageId?:number}){
  const audio=useRef<HTMLAudioElement>(null);
  const [loading,wait]=useState(false);
  const [playing,play]=useState(false);
  const [seconds,time]=useState(0);
  const [error,fail]=useState('');
  useEffect(()=>{
    const el=audio.current!;
    const stop=()=>el.pause();
    document.addEventListener('visibilitychange',stop);
    return ()=>{
      document.removeEventListener('visibilitychange',stop);
      el.pause();
      if(el.src)URL.revokeObjectURL(el.src);
    };
  },[]);
  const toggle=async()=>{
    const el=audio.current;
    if(!el||loading)return;
    if(!el.paused){el.pause();return;}
    wait(true);fail('');
    try{
      if(!el.src){
        const bytes=await invokeCmd('library_media',{handle:file.handle,messageId});
        if(!el.isConnected||document.hidden||document.querySelector('dialog[open]'))return;
        el.src=URL.createObjectURL(new Blob([bytes],{type:file.mime}));
      }
      pauseOthers(el);
      await el.play();
    }catch(e){fail(e instanceof Error?'无法播放这段语音，请查看附件。':readableError(e));}
    finally{wait(false);}
  };
  return <div className="arc-audio">
    <audio hidden ref={audio} onPlaying={()=>play(true)} onPause={()=>play(false)}
      onTimeUpdate={e=>time(Math.ceil(e.currentTarget.duration-e.currentTarget.currentTime))}/>
    <button disabled={loading} aria-label={playing?'暂停语音':'播放语音'} onClick={()=>void toggle()}>
      {playing?<Pause size={17}/>:<Play size={17}/>}
      {loading?'读取中…':playing?'播放中':'语音'}{seconds>0&&Number.isFinite(seconds)&&<small>剩余 {seconds} 秒</small>}
    </button>
    <button aria-label="查看语音" title="查看语音与另存" onClick={()=>{audio.current?.pause();open();}}><Ellipsis size={17}/></button>
    {error&&<small role="alert">{error}</small>}
  </div>;
}

function audioTime(seconds:number){
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
}

function VoicePlayer({url,fail}:{url:string;fail:()=>void}){
  const audio=useRef<HTMLAudioElement>(null);
  const [playing,setPlaying]=useState(false);
  const [duration,setDuration]=useState(0);
  const [time,setTime]=useState(0);
  const [rate,setRate]=useState(1);
  const [volume,setVolume]=useState(1);
  useEffect(()=>{
    const el=audio.current!;
    const pause=()=>el.pause();
    document.addEventListener('visibilitychange',pause);
    return ()=>{document.removeEventListener('visibilitychange',pause);pause();};
  },[]);
  const toggle=()=>{
    const el=audio.current!;
    if(!el.paused){el.pause();return;}
    pauseOthers(el);
    void el.play().catch(e=>{if(e.name!=='AbortError')fail();});
  };
  const seek=(seconds:number)=>{
    audio.current!.currentTime=seconds;
    setTime(seconds);
  };
  return <div className="arc-player">
    <audio hidden ref={audio} src={url} onError={fail} onPlaying={()=>setPlaying(true)}
      onPause={e=>{setPlaying(false);setTime(e.currentTarget.currentTime);}}
      onDurationChange={({currentTarget:el})=>setDuration(Number.isFinite(el.duration)?el.duration:0)}
      onTimeUpdate={e=>setTime(e.currentTarget.currentTime)} onRateChange={e=>setRate(e.currentTarget.playbackRate)}
      onVolumeChange={({currentTarget:el})=>setVolume(el.muted?0:el.volume)}/>
    <button className="lb-icon" aria-label={playing?'暂停语音':'播放语音'} onClick={toggle}>{playing?<Pause/>:<Play/>}</button>
    <input type="range" aria-label="播放进度" aria-valuetext={audioTime(time)+' / '+audioTime(duration)}
      min={0} max={duration} step={0.1} disabled={!duration} value={time} onChange={e=>seek(e.target.valueAsNumber)}
      onKeyDown={e=>{
        // 首次 timeupdate 前滑块仍为零，Home 可能不会触发 change。
        if(e.key==='Home'||e.key==='End'){
          e.preventDefault();
          seek(e.key==='Home'?0:duration);
        }
      }}/>
    <small>{audioTime(time)} / {audioTime(duration)}</small>
    <button className="lb-icon" title="切换播放速度" aria-label={'播放速度 '+rate+' 倍'}
      onClick={()=>{audio.current!.playbackRate=rate===2?0.75:rate+0.25;}}>{rate}×</button>
    <button className="lb-icon" aria-label={volume?'静音':'取消静音'} onClick={()=>{
      const el=audio.current!;
      el.muted=volume>0;
      if(!el.volume)el.volume=1;
      // volumechange 异步到达，下一次方向键需要立即读到恢复后的滑块值。
      setVolume(el.muted?0:el.volume);
    }}>{volume?<Volume2/>:<VolumeX/>}</button>
    <input aria-label="音量" type="range" min={0} max={1} step={0.05} value={volume}
      onChange={e=>{
        setVolume(e.target.valueAsNumber);
        audio.current!.muted=false;
        audio.current!.volume=e.target.valueAsNumber;
      }}/>
  </div>;
}

const documentTypes:Record<string,string>={
  'application/pdf':'PDF','text/plain':'TXT',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'DOCX',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'XLSX',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':'PPTX',
};

export function Preview({file,open,live,play,messageId}:{file:ArchiveMedia;open?:()=>void;live?:boolean;play?:boolean;messageId?:number}){
  const [url,setUrl]=useState('');
  const [failure,fail]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  const picture=file.mime.startsWith('image/');
  const audio=file.mime.startsWith('audio/');
  const video=file.mime.startsWith('video/');
  const doc=documentTypes[file.mime];
  const thumb=!!open;
  useEffect(()=>{
    if(doc||thumb&&(!(picture||video)||file.size>5*1024*1024))return;
    let request=0, link='';
    const release=()=>{
      request++;
      if(link)URL.revokeObjectURL(link);
      link='';
    };
    const observer=new IntersectionObserver(([e])=>{
      if(!e?.isIntersecting){
        if(thumb){release();setUrl('');}
        return;
      }
      if(!thumb)observer.disconnect();
      const token=++request;
      fail(false);
      void invokeCmd('library_media',{handle:file.handle,messageId}).then(data=>{
        if(token!==request)return;
        link=URL.createObjectURL(new Blob([data],{type:file.mime}));setUrl(link);
      }).catch(()=>{if(token===request)fail(true);});
    },{rootMargin:thumb?'160px 0px':'0px'});
    observer.observe(box.current!);
    return ()=>{observer.disconnect();release();};
  },[file.handle,file.mime,file.size,picture,video,thumb,doc,messageId]);
  if(doc){
    const Icon=doc==='XLSX'?FileSpreadsheet:doc==='PPTX'?Presentation:FileText;
    const size=file.size<1024?file.size+' 字节':file.size<1048576?Math.ceil(file.size/1024)+' KB':(file.size/1048576).toFixed(1)+' MB';
    if(open)return <button className="arc-document" onClick={open} aria-label={'查看'+doc+'附件'}>
      <Icon size={21}/><b>{doc}</b><small>{size}</small><Download size={16}/>
    </button>;
    return <div className="arc-preview arc-file-info"><Icon size={36}/><b>{doc} 文件 · {file.size.toLocaleString('zh-CN')} 字节</b>
      <small>仅在本机保存。请确认来源可信后再打开。</small></div>;
  }
  const label=live?'实况照片':picture?'图片':audio?'语音':'视频';
  return <div className="arc-preview" ref={box}>
    {thumb?<button className="arc-thumb" onClick={open} aria-label={'查看'+label}>
      {url&&!failure?video?<><video src={url+'#t=0.1'} preload="metadata" muted playsInline aria-hidden="true" onError={()=>fail(true)}/>
        <span className="arc-live"><Play size={13}/>视频</span></>:<img src={url} alt="" onError={()=>fail(true)}/>:<>{picture?<Image/>:<Play/>}
          {file.size>5*1024*1024?label+' · '+(file.size/1024/1024).toFixed(1)+' MB':label}</>}
      {live&&<span className="arc-live"><CircleDot size={13}/>实况</span>}
    </button>:
      failure?<p role="alert">系统暂时无法预览此附件，可导出后使用本机播放器查看。</p>:!url?<p>正在读取…</p>:
      picture?<Photo url={url} fail={()=>fail(true)}/>:audio?<VoicePlayer url={url} fail={()=>fail(true)}/>:<video src={url} controls autoPlay={play} muted={play} playsInline onError={()=>fail(true)}/>}
  </div>;
}

function Photo({url,fail}:{url:string;fail:()=>void}){
  const frame=useRef<HTMLButtonElement>(null);
  const image=useRef<HTMLImageElement>(null);
  const [canZoom,allowZoom]=useState(false);
  const [zoomed,zoom]=useState(false);
  const point=useRef<[number,number]>([0.5,0.5]);
  useLayoutEffect(()=>{
    const box=frame.current!, img=image.current!;
    const check=()=>{
      const large=img.naturalWidth>box.clientWidth||img.naturalHeight>box.clientHeight;
      allowZoom(large);
      if(!large)zoom(false);
    };
    const observer=new ResizeObserver(check);
    observer.observe(box);
    img.addEventListener('load',check);
    check();
    return ()=>{observer.disconnect();img.removeEventListener('load',check);};
  },[]);
  useLayoutEffect(()=>{
    const box=frame.current!,img=image.current!;
    box.scrollLeft=zoomed?point.current[0]*img.naturalWidth-box.clientWidth/2:0;
    box.scrollTop=zoomed?point.current[1]*img.naturalHeight-box.clientHeight/2:0;
  },[zoomed]);
  const label=zoomed?'适应窗口':canZoom?'查看实际尺寸':'大图';
  return <button className="arc-photo" ref={frame} disabled={!canZoom} title={label} aria-label={label}
    aria-pressed={zoomed} onClick={e=>{
      const rect=image.current!.getBoundingClientRect();
      point.current=e.detail&&e.target===image.current?[(e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height]:[0.5,0.5];
      zoom(!zoomed);
    }}>
    <img ref={image} src={url} alt="大图" onError={fail}/>
  </button>;
}

function SaveAttachment({file,section,messageId,live}:{file:ArchiveMedia;section:ArchiveSection;messageId?:number;live:boolean}){
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  async function save(){
    setBusy(true);setNotice('');
    try{
      const result=await invokeCmd('library_archive',{action:'saveAttachment',section,query:{mediaHandle:file.handle,messageId}},600000);
      if(result&&'name' in result)setNotice('已保存为 '+result.name);
    }catch(e){setNotice(readableError(e));}
    finally{setBusy(false);}
  }
  const label=live?(file.live?'另存照片':'另存实况视频'):'另存附件';
  return <><button className={documentTypes[file.mime]?'lib-btn primary':'lib-btn'} disabled={busy} onClick={()=>void save()}><Download/>{label}</button><small role="status">{notice}</small></>;
}

export function MediaGrid({files,section,messageId}:{files:ArchiveMedia[];section:ArchiveSection;messageId?:number}) {
  const [selected,select]=useState<string>();
  const slides=mediaSlides(files);
  const index=slides.findIndex(s=>s.still.handle===selected);
  const slide=slides[index];
  return <>
    <div className="arc-grid">{slides.map(({still,clip})=>still.mime.startsWith('audio/')
      ?<VoiceButton file={still} key={still.handle} messageId={messageId} open={()=>select(still.handle)}/>
      :<Preview file={still} key={still.handle} live={!!clip} messageId={messageId} open={()=>select(still.handle)}/>)}</div>
    {slide&&<MediaViewer slide={slide} section={section} messageId={messageId} index={index} count={slides.length}
      go={i=>select(slides[i]!.still.handle)} close={()=>select(undefined)}/>}
  </>;
}

export function MediaViewer({slide,section,messageId,index,count,go,close,children}:{
  slide:ReturnType<typeof mediaSlides>[number];section:ArchiveSection;messageId?:number;
  index:number;count:number;go:(i:number)=>void;close:()=>void;children?:ReactNode;
}){
  const [moving,setMoving]=useState(false);
  const step=(dir:number)=>{
    if(index+dir<0||index+dir>=count)return;
    setMoving(false);
    go(index+dir);
  };
  const file=moving&&slide.clip?slide.clip:slide.still;
  const key=messageId+':'+file.handle;
  const doc=documentTypes[file.mime];
  const label=doc?'文件详情':slide.clip?'实况照片':'媒体预览';
  return <Dialog large={!doc} step={count>1?step:undefined} label={doc&&count===1?label:label+' · '+(index+1)+' / '+count} close={close}>
      <Preview file={file} key={key} play={moving} messageId={messageId}/>
      {children}
      {file.transcript&&<p className="arc-written">{file.transcript}</p>}
      <footer>
        {slide.clip&&<button className="lib-btn" onClick={()=>setMoving(!moving)}>
          {moving?<><Image/>返回照片</>:<><Play/>播放实况</>}
        </button>}
        <SaveAttachment file={file} key={key} section={section} messageId={messageId} live={!!slide.clip}/>
        {count>1&&<><button className="lib-btn" disabled={!index} onClick={()=>step(-1)}>上一项</button>
        <button className="lib-btn" disabled={index===count-1} onClick={()=>step(1)}>下一项</button></>}
      </footer>
    </Dialog>;
}
