import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Dialog, Preview } from './MediaGrid';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { readableError } from './libraryModel';
import type { ArchiveMedia, ArchiveSection } from './archiveModel';

export type Clip = {file:ArchiveMedia; label:string};
type Row=Clip & {draft:string; saved:string; error?:string; skipped?:boolean};
const available=(row:Row)=>!row.draft.trim()&&!row.saved;
type RelayPlan={endpoint:string;tickets:Map<string,string>};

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
  const [leaving,setLeaving]=useState(false);
  const [stop,stopping]=useState(false);
  const [plan,setPlan]=useState<RelayPlan>();
  const confirmation=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(plan)confirmation.current?.closest('dialog')?.scrollTo(0,0);
  },[plan]);
  const [checking,setChecking]=useState(false);
  const [notice,setNotice]=useState('');
  const [model,setModel]=useState('');
  const modelEndpoint=useRef('');
  const validModel=/^[a-zA-Z0-9._/:-]{1,128}$/.test(model.trim());
  const relayButton=useRef<HTMLButtonElement>(null);
  const cancelPreview=()=>{
    setPlan(undefined);
    requestAnimationFrame(()=>relayButton.current?.focus());
  };
  const cancelled=useRef(false);
  useEffect(()=>{cancelled.current=false;return ()=>{cancelled.current=true;};},[]);
  const update=(index:number,patch:Partial<Row>)=>setRows(before=>before.map((r,i)=>i===index?{...r,...patch}:r));
  const batch=rows.length>1;
  const queue=rows.flatMap((row,i)=>available(row)&&!row.skipped?[i]:[]);
  const locked=saving||current!=null||checking||!!plan;
  const unsaved=rows.filter(row=>row.draft.trim()!==row.saved).length;
  const requestClose=()=>{
    if(saving)return;
    if(plan){cancelPreview();return;}
    if(current!=null){
      cancelled.current=true;
      stopping(true);
      setLeaving(true);
    }else if(unsaved)setLeaving(true);
    else close();
  };
  const preview=async()=>{
    setChecking(true);setNotice('');
    try{
      const tickets=new Map<string,string>();
      let endpoint='', preferred='';
      for(const i of queue){
        if(cancelled.current)return;
        const handle=rows[i]!.file.handle;
        const result=await invokeCmd('library_voice_relay',{request:{section,handle,messageId}});
        if(!('ticket' in result)||(endpoint&&endpoint!==result.endpoint))throw new Error('服务已变化，请重新确认。');
        endpoint=result.endpoint;
        preferred=result.model;
        tickets.set(handle,result.ticket);
      }
      if(modelEndpoint.current!==endpoint){
        modelEndpoint.current=endpoint;
        setModel(preferred);
      }
      setPlan({endpoint,tickets});
    }catch(e){setNotice(e instanceof Error?e.message:readableError(e));}
    finally{setChecking(false);}
  };
  const relay=async(handle:string,confirmed:RelayPlan)=>{
    const ticket=confirmed.tickets.get(handle);
    if(!ticket)throw new Error('语音已变化，请重新确认。');
    const result=await invokeCmd('library_voice_relay',{request:{section,handle,messageId,
      send:{ticket,consent:true,model:model.trim()}}},100000);
    if(!('text' in result))throw new Error('没有收到转写结果。');
    return result.text;
  };
  const run=async(confirmed?:RelayPlan)=>{
    setPlan(undefined);setNotice('');
    cancelled.current=false;stopping(false);
    for(const i of queue){
      if(cancelled.current)break;
      setCurrent(i);update(i,{error:''});
      try{
        const file=rows[i]!.file;
        const draft=confirmed?await relay(file.handle,confirmed):await recognize(file,()=>cancelled.current,messageId);
        if(draft)update(i,{draft});
      }catch(e){
        if(!cancelled.current)update(i,{error:e instanceof Error?e.message:readableError(e)});
        if(confirmed)break;
      }
    }
    cancelled.current=false;setCurrent(undefined);stopping(false);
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
  return <><Dialog label="语音转文字" close={requestClose}><div className="arc-voice">
    <small aria-live="polite">{unsaved?'还有 '+unsaved+' 段未保存，请逐条核对。':'核对后逐条保存。自动转写只处理空白项。'}</small>
    {current!=null?<div role="status">正在转写第 {current+1} 段
      <button className="lb-link" disabled={stop} onClick={()=>{cancelled.current=true;stopping(true);}}>{stop?'正在停止…':'停止后续转写'}</button>
    </div>:rows.some(available)&&(plan?<div ref={confirmation} className="arc-relay" role="group" aria-label="确认中转转写" onKeyDown={e=>{
      if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();cancelPreview();}
    }}>
      <b>发送 {queue.length} 段语音到已绑定的中转站？</b>
      {batch&&<span>仅发送第 {queue.map(i=>i+1).join('、')} 段</span>}
      <code>{plan.endpoint}</code>
      <label>转写模型<input autoFocus value={model} maxLength={128} autoComplete="off" spellCheck={false} aria-invalid={!validModel} aria-describedby="voice-model-hint" onChange={e=>setModel(e.target.value)}/></label>
      <small id="voice-model-hint">{validModel?'本机会按账号和中转地址记住上次转写成功的模型名。':'请输入服务商提供的模型名，可使用英文字母、数字和 . _ / : -'}</small>
      <small>只发送原音频文件（可能含元数据）和模型名。中转站可能转发给上游。每段计一次调用，费用以服务商为准，失败即停止。</small>
      <div className="arc-voice-actions">
        <button className="lib-btn primary" disabled={!validModel} onClick={()=>void run(plan)}>确认发送语音</button>
        <button className="lib-btn" onClick={cancelPreview}>取消</button>
      </div>
    </div>:<>
      <div className="arc-voice-actions">
        {!USE_MOCK&&<button ref={relayButton} className="lib-btn primary" disabled={locked||!queue.length} onClick={()=>void preview()}>{checking?'正在核对…':'中转转写'}</button>}
        <button className="lib-btn" disabled={locked||!queue.length} onClick={()=>void run()}>本机转写{queue.length>1?' '+queue.length+' 段':''}</button>
        {batch&&<small role="status">{queue.length?'已选 '+queue.length+' 段':'请勾选要转写的语音'}</small>}
      </div>
      <small>{!USE_MOCK&&'中转转写使用已绑定的 AI 服务，发送前会再次确认。'}本机转写使用 Windows 听写，单段最长两分钟。</small>
      {notice&&<p role="alert">{notice}</p>}
    </>)}
    {rows.map((row,i)=><section key={row.file.handle}>
      {batch&&available(row)?<label className="arc-voice-pick">
        <input type="checkbox" aria-label={'转写第 '+(i+1)+' 段'} checked={!row.skipped} disabled={locked}
          onChange={e=>{update(i,{skipped:!e.target.checked});setNotice('');}}/>
        <b>第 {i+1} 段 · {row.label}</b>
      </label>:<b>{batch&&'第 '+(i+1)+' 段 · '}{row.label}</b>}
      <Preview file={row.file} messageId={messageId}/>
      <textarea aria-label={'核对第 '+(i+1)+' 段文字'} placeholder="转写后在这里校对，也可以手动填写" rows={3} value={row.draft} disabled={locked}
        maxLength={4000} onChange={e=>update(i,{draft:e.target.value})}/>
      {row.error&&<p role="alert">{row.error}</p>}
      <button className="lib-btn" disabled={locked||row.draft.trim()===row.saved} onClick={()=>void save(i,row)}>
        {row.saved&&row.saved===row.draft.trim()?'已保存':row.saved&&!row.draft.trim()?'清除已保存的文字':'保存转写'}</button>
    </section>)}
  </div></Dialog>
  {leaving&&<Dialog label="退出语音校对？" close={()=>setLeaving(false)}>
    {current!=null&&<p>后续转写已停止。当前请求可能仍在处理，关闭后不会保存结果。</p>}
    {!!unsaved&&<p>还有 {unsaved} 段文字未保存。放弃后需重新转写或输入，已保存的内容不受影响。</p>}
    {!unsaved&&current==null&&<p>转写已停止，已保存的内容不受影响。</p>}
    <footer>
      <button className="lib-btn" onClick={close}>{unsaved||current!=null?'放弃并关闭':'关闭校对'}</button>
      <button className="lib-btn primary" onClick={()=>setLeaving(false)}>继续校对</button>
    </footer>
  </Dialog>}</>;
}
