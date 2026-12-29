import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Download, FileText, Image, Play, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { ArchiveMedia, ArchiveSection } from './archiveModel';
import { readableError } from './libraryModel';
import './archive.css';

export function Dialog({label,children,close,large}:{label:string;children:ReactNode;close:()=>void;large?:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current!;d.showModal();return ()=>d.close();},[]);
  return <dialog ref={ref} aria-label={label} className={'lb-dialog arc-dialog'+(large?' arc-wide':'')} onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===ref.current)close();}}>
    <div><header><h2>{label}</h2><button aria-label="关闭" className="lb-icon" onClick={close}><X/></button></header>{children}</div>
  </dialog>;
}
export function Preview({file,open}:{file:ArchiveMedia;open?:()=>void}){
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
      void invokeCmd('library_media',{handle:file.handle}).then(data=>{
        if(disposed)return;
        link=URL.createObjectURL(new Blob([data],{type:file.mime}));setUrl(link);
      }).catch(()=>{if(!disposed)fail(true);});
    });
    observer.observe(box.current!);
    return ()=>{disposed=true;observer.disconnect();if(link)URL.revokeObjectURL(link);};
  },[file.handle,file.mime,file.size,picture,thumb,doc]);
  if(doc)return <div className="arc-preview">{thumb?<button onClick={open} aria-label={'查看'+doc+'附件'}><FileText/>{doc}</button>:
    <p><FileText size={18}/> {doc} 文件 · {file.size.toLocaleString('zh-CN')} 字节<br/>仅在本机保存。请确认来源可信后再打开。</p>}</div>;
  const label=picture?'图片':audio?'语音':'视频';
  return <div className="arc-preview" ref={box}>
    {thumb?<button onClick={open} aria-label={'查看'+label}>{url&&!failure?<img src={url} alt="" onError={()=>fail(true)}/>:<>{picture?<Image/>:<Play/>}{label}</>}</button>:
      failure?<p role="alert">系统暂时无法预览此附件，可导出后使用本机播放器查看。</p>:!url?<p>正在读取…</p>:
      picture?<img src={url} alt="大图" onError={()=>fail(true)}/>:audio?<audio src={url} controls onError={()=>fail(true)}/>:<video src={url} controls onError={()=>fail(true)}/>}
  </div>;
}

function SaveAttachment({file,section,messageId}:{file:ArchiveMedia;section:ArchiveSection;messageId?:number}){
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
  return <><button className="lib-btn" disabled={busy} onClick={()=>void save()}><Download/>另存附件</button><small role="status">{notice}</small></>;
}

export function MediaGrid({files,section,messageId}:{files:ArchiveMedia[];section:ArchiveSection;messageId?:number}) {
  const [index,view]=useState<number>();
  const file=index===undefined?undefined:files[index];
  return <>
    <div className="arc-grid">{files.map((m,i)=><Preview file={m} key={m.handle} open={()=>view(i)}/>)}</div>
    {file&&index!==undefined&&<Dialog large label={'媒体预览 · '+(index+1)+' / '+files.length} close={()=>view(undefined)}>
      <Preview file={file} key={file.handle}/>
      {file.transcript&&<p className="arc-written">{file.transcript}</p>}
      <footer><SaveAttachment file={file} key={file.handle} section={section} messageId={messageId}/>
        {files.length>1&&<><button className="lib-btn" disabled={!index} onClick={()=>view(index-1)}>上一项</button>
        <button className="lib-btn" disabled={index===files.length-1} onClick={()=>view(index+1)}>下一项</button></>}
      </footer>
    </Dialog>}
  </>;
}
