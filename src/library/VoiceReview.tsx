import { useEffect, useRef, useState } from 'react';
import { Dialog, Preview } from './MediaGrid';
import { invokeCmd } from '../ipc/client';
import { readableError } from './libraryModel';
import type { ArchiveMedia, ArchiveSection } from './archiveModel';

export type Clip = {file:ArchiveMedia; label:string};
type Row=Clip & {draft:string; saved:string; error?:string};

async function recognize(file:ArchiveMedia, cancelled:()=>boolean, messageId?:number){
  const audio=await invokeCmd('library_media',{handle:file.handle,messageId});
  if(cancelled())return;
  const decoder=new OfflineAudioContext(1,1,16000);
  const source=await decoder.decodeAudioData(audio).catch(()=>undefined);
  if(!source)throw new Error('系统无法解码这段语音，可手动填写。');
  if(source.duration>120)throw new Error('语音超过两分钟，可手动填写。');
  if(cancelled())return;
  const mono=new Float32Array(source.length);
  for(let ch=0;ch<source.numberOfChannels;ch++){
    const data=source.getChannelData(ch);
    for(let i=0;i<mono.length;i++)mono[i]=mono[i]!+data[i]!/source.numberOfChannels;
  }
  const samples=Int16Array.from(mono,n=>Math.round(Math.max(-1,Math.min(1,n))*32767));
  return invokeCmd('library_transcribe',new Uint8Array(samples.buffer),100000);
}

export default function VoiceReview({clips,section,messageId,changed,close}:{
  clips:Clip[];section:ArchiveSection;messageId?:number;changed:(file:ArchiveMedia)=>void;close:()=>void;
}){
  const [rows,setRows]=useState<Row[]>(()=>clips.map(c=>({...c,draft:c.file.transcript??'',saved:c.file.transcript??''})));
  const [current,setCurrent]=useState<number>();
  const [saving,setSaving]=useState(false);
  const [stop,stopping]=useState(false);
  const cancelled=useRef(false);
  useEffect(()=>{cancelled.current=false;return ()=>{cancelled.current=true;};},[]);
  const update=(index:number,patch:Partial<Row>)=>setRows(before=>before.map((r,i)=>i===index?{...r,...patch}:r));
  const queue=rows.flatMap((row,i)=>row.draft.trim()||row.saved?[]:[i]);
  const run=async()=>{
    cancelled.current=false;stopping(false);
    for(const i of queue){
      if(cancelled.current)break;
      setCurrent(i);update(i,{error:''});
      try{
        const draft=await recognize(rows[i]!.file,()=>cancelled.current,messageId);
        if(draft)update(i,{draft});
      }catch(e){if(!cancelled.current)update(i,{error:e instanceof Error?e.message:readableError(e)});}
    }
    setCurrent(undefined);stopping(false);
  };
  const save=async(i:number,row:Row)=>{
    setSaving(true);
    const text=row.draft.trim();
    try{
      await invokeCmd('library_archive',{section,action:'transcript',query:{voiceHandle:row.file.handle,transcript:text,messageId}});
      update(i,{saved:text,draft:text,error:''});changed({...row.file,transcript:text});
    }catch(e){update(i,{error:readableError(e)});}
    finally{setSaving(false);}
  };
  return <Dialog label="语音转文字" close={close}><div className="arc-voice">
    <small>使用 Windows 离线听写，单段最长两分钟。音频留在本机。请核对后逐条保存，关闭会放弃未保存的文字。</small>
    {current!=null?<div role="status">正在转写第 {current+1} 段，共 {rows.length} 段
      <button className="lb-link" disabled={stop} onClick={()=>{cancelled.current=true;stopping(true);}}>{stop?'正在停止…':'停止后续转写'}</button>
    </div>:!!queue.length&&<button className="lib-btn primary" disabled={saving} onClick={()=>void run()}>本机转写{queue.length>1?' '+queue.length+' 段':''}</button>}
    {rows.map((row,i)=><section key={row.file.handle}>
      <b>{row.label}</b>
      <Preview file={row.file} messageId={messageId}/>
      <textarea aria-label={'核对第 '+(i+1)+' 段文字'} placeholder="转写后在这里校对，也可以手动填写" rows={3} value={row.draft} disabled={saving||current!=null}
        maxLength={4000} onChange={e=>update(i,{draft:e.target.value})}/>
      {row.error&&<p role="alert">{row.error}</p>}
      <button className="lib-btn" disabled={saving||current!=null||row.draft.trim()===row.saved} onClick={()=>void save(i,row)}>
        {row.saved&&row.saved===row.draft.trim()?'已保存':row.saved&&!row.draft.trim()?'清除已保存的文字':'保存转写'}</button>
    </section>)}
  </div></Dialog>;
}
