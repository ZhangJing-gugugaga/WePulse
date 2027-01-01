import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleDot, Download, Ellipsis, FileText, Image, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import { mediaSlides } from './archiveModel';
import { invokeCmd } from '../ipc/client';
import type { ArchiveMedia, ArchiveSection } from './archiveModel';
import { readableError } from './libraryModel';
import './archive.css';

export function Dialog({label,children,close,large,step}:{label:string;children:ReactNode;close:()=>void;large?:boolean;step?:(dir:number)=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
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
  return <div className="arc-player">
    <audio hidden ref={audio} src={url} onError={fail} onPlaying={()=>setPlaying(true)} onPause={()=>setPlaying(false)}
      onDurationChange={({currentTarget:el})=>setDuration(Number.isFinite(el.duration)?el.duration:0)}
      onTimeUpdate={e=>setTime(e.currentTarget.currentTime)} onRateChange={e=>setRate(e.currentTarget.playbackRate)}
      onVolumeChange={({currentTarget:el})=>setVolume(el.muted?0:el.volume)}/>
    <button className="lb-icon" aria-label={playing?'暂停语音':'播放语音'} onClick={toggle}>{playing?<Pause/>:<Play/>}</button>
    <input type="range" aria-label="播放进度" aria-valuetext={audioTime(time)+' / '+audioTime(duration)}
      min={0} max={duration} step={0.1} disabled={!duration} value={time} onChange={e=>{
        setTime(e.target.valueAsNumber);
        audio.current!.currentTime=e.target.valueAsNumber;
      }}/>
    <small>{audioTime(time)} / {audioTime(duration)}</small>
    <button className="lb-icon" title="切换播放速度" aria-label={'播放速度 '+rate+' 倍'}
      onClick={()=>{audio.current!.playbackRate=rate===2?0.75:rate+0.25;}}>{rate}×</button>
    <button className="lb-icon" aria-label={volume?'静音':'取消静音'} onClick={()=>{
      const el=audio.current!;
      el.muted=volume>0;
      if(!el.volume)el.volume=1;
    }}>{volume?<Volume2/>:<VolumeX/>}</button>
    <input aria-label="音量" type="range" min={0} max={1} step={0.05} value={volume}
      onChange={e=>{
        setVolume(e.target.valueAsNumber);
        audio.current!.muted=false;
        audio.current!.volume=e.target.valueAsNumber;
      }}/>
  </div>;
}

export function Preview({file,open,live,play,messageId}:{file:ArchiveMedia;open?:()=>void;live?:boolean;play?:boolean;messageId?:number}){
  const [url,setUrl]=useState('');
  const [failure,fail]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  const picture=file.mime.startsWith('image/');
  const audio=file.mime.startsWith('audio/');
  const doc=file.mime==='application/pdf'?'PDF':file.mime==='text/plain'?'TXT':'';
  const thumb=!!open;
  useEffect(()=>{
    if(doc||thumb&&(!picture||file.size>5*1024*1024))return;
    let disposed=false, link='';
    const observer=new IntersectionObserver(([e])=>{
      if(!e?.isIntersecting||disposed)return;
      observer.disconnect();
      void invokeCmd('library_media',{handle:file.handle,messageId}).then(data=>{
        if(disposed)return;
        link=URL.createObjectURL(new Blob([data],{type:file.mime}));setUrl(link);
      }).catch(()=>{if(!disposed)fail(true);});
    });
    observer.observe(box.current!);
    return ()=>{disposed=true;observer.disconnect();if(link)URL.revokeObjectURL(link);};
  },[file.handle,file.mime,file.size,picture,thumb,doc,messageId]);
  if(doc)return <div className="arc-preview">{thumb?<button onClick={open} aria-label={'查看'+doc+'附件'}><FileText/>{doc}</button>:
    <p><FileText size={18}/> {doc} 文件 · {file.size.toLocaleString('zh-CN')} 字节<br/>仅在本机保存。请确认来源可信后再打开。</p>}</div>;
  const label=live?'实况照片':picture?'图片':audio?'语音':'视频';
  return <div className="arc-preview" ref={box}>
    {thumb?<button onClick={open} aria-label={'查看'+label}>
      {url&&!failure?<img src={url} alt="" onError={()=>fail(true)}/>:<>{picture?<Image/>:<Play/>}{label}</>}
      {live&&<span className="arc-live"><CircleDot size={13}/>实况</span>}
    </button>:
      failure?<p role="alert">系统暂时无法预览此附件，可导出后使用本机播放器查看。</p>:!url?<p>正在读取…</p>:
      picture?<img src={url} alt="大图" onError={()=>fail(true)}/>:audio?<VoicePlayer url={url} fail={()=>fail(true)}/>:<video src={url} controls autoPlay={play} muted={play} playsInline onError={()=>fail(true)}/>}
  </div>;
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
  return <><button className="lib-btn" disabled={busy} onClick={()=>void save()}><Download/>{label}</button><small role="status">{notice}</small></>;
}

export function MediaGrid({files,section,messageId}:{files:ArchiveMedia[];section:ArchiveSection;messageId?:number}) {
  const [selected,select]=useState<string>();
  const [moving,setMoving]=useState(false);
  const slides=mediaSlides(files);
  const index=slides.findIndex(s=>s.still.handle===selected);
  const slide=slides[index];
  const file=moving?slide?.clip:slide?.still;
  const view=(item?:string)=>{setMoving(false);select(item);};
  const step=(dir:number)=>{const next=slides[index+dir];if(next)view(next.still.handle);};
  return <>
    <div className="arc-grid">{slides.map(({still,clip})=>still.mime.startsWith('audio/')
      ?<VoiceButton file={still} key={still.handle} messageId={messageId} open={()=>view(still.handle)}/>
      :<Preview file={still} key={still.handle} live={!!clip} messageId={messageId} open={()=>view(still.handle)}/>)}</div>
    {file&&slide&&<Dialog large step={slides.length>1?step:undefined} label={(slide.clip?'实况照片':'媒体预览')+' · '+(index+1)+' / '+slides.length} close={()=>view()}>
      <Preview file={file} key={file.handle} play={moving} messageId={messageId}/>
      {file.transcript&&<p className="arc-written">{file.transcript}</p>}
      <footer>
        {slide.clip&&<button className="lib-btn" onClick={()=>setMoving(!moving)}>
          {moving?<><Image/>返回照片</>:<><Play/>播放实况</>}
        </button>}
        <SaveAttachment file={file} key={file.handle} section={section} messageId={messageId} live={!!slide.clip}/>
        {slides.length>1&&<><button className="lib-btn" disabled={!index} onClick={()=>step(-1)}>上一项</button>
        <button className="lib-btn" disabled={index===slides.length-1} onClick={()=>step(1)}>下一项</button></>}
      </footer>
    </Dialog>}
  </>;
}
