import {useMemo,useState,type ReactNode} from 'react';
import {FolderOpen,Image,LocateFixed,Star,Video} from 'lucide-react';
import type {LibraryMessage} from '../ipc/contract';
import {wallItems} from './archiveModel';
import {localStamp,messageTitle} from './libraryModel';
import {Preview,MediaViewer} from './MediaGrid';
import {Match} from './Match';

type Props={
  messages:LibraryMessage[];name:(m:LibraryMessage)=>string;keyword:string;
  actions:(m:LibraryMessage)=>ReactNode;archive:(id:string)=>void;
  locate:(m:LibraryMessage)=>void;filterSender:(m:LibraryMessage)=>void;
};
const sender=(m:LibraryMessage)=>m.mine?'我':m.senderName||'未署名';
const clock=(m:LibraryMessage)=>localStamp(m.sentAtLocal).slice(-5);

export default function MediaWall({messages,name,actions,archive,locate,filterSender,keyword}:Props){
  const {days,slides}=useMemo(()=>wallItems(messages),[messages]);
  const [selected,select]=useState<string>();
  const index=slides.findIndex(s=>s.key===selected);
  const current=slides[index];
  const source=(m:LibraryMessage)=><div className="wall-source">
    {m.starred&&<Star size={13} fill="currentColor"/>}
    {(m.withdrawn||name(m)!==sender(m))&&<b title={name(m)}>{name(m)}</b>}
    {!m.withdrawn&&<button title={'只看此人 · '+sender(m)} disabled={!m.senderId} onClick={()=>filterSender(m)}>
      {name(m)===sender(m)?<b>{sender(m)}</b>:sender(m)}
    </button>}
    <time>{clock(m)}</time>
  </div>;
  return <>
    {Array.from(days,([date,day])=><section className="wall-day" aria-label={date} key={date}>
      <h2>{date}<small>{day.indices.length>0&&day.indices.length+' 件可查看'}{day.indices.length>0&&day.missing.length>0?' · ':''}
        {day.missing.length>0&&day.missing.length+' 条仅有记录'}</small></h2>
      {!!day.indices.length&&<div className="wall-grid">{day.indices.map(i=>{
        const {key,message:m,still,clip}=slides[i]!;
        return <article key={key} className="wall-tile" aria-label={name(m)+' '+clock(m)}>
          <div className="lb-attachment">
            <Preview file={still} live={!!clip} messageId={m.id} open={()=>select(key)}/>
            <div className="wall-tools">
              <button className="lb-icon" title="查看媒体档案" aria-label="查看媒体档案" onClick={()=>archive(m.attachment!.entryId)}><FolderOpen/></button>
              {actions(m)}
            </div>
          </div>
          {source(m)}
        </article>;
      })}</div>}
      {day.missing.map(m=><article key={m.id} className="lb-message wall-missing">
        {m.typeCode===3?<Image/>:<Video/>}
        <div className="lb-body">{source(m)}
          <div className="lb-text" data-withdrawn={m.withdrawn}>
            <Match text={messageTitle(m)} query={keyword}/>{!m.withdrawn&&<small>本机无原件</small>}
          </div>
        </div>
        {actions(m)}
      </article>)}
    </section>)}
    {current&&<MediaViewer slide={current} section="media" messageId={current.message.id}
      index={index} count={slides.length} go={i=>select(slides[i]!.key)} close={()=>select(undefined)}>
      <div className="wall-caption" aria-live="polite">
        <div><b>{name(current.message)}</b><small>
          {name(current.message)!==sender(current.message)&&sender(current.message)+' · '}{localStamp(current.message.sentAtLocal)}
        </small></div>
        <button className="lb-link" onClick={()=>locate(current.message)}><LocateFixed size={15}/>定位原话</button>
      </div>
    </MediaViewer>}
  </>;
}
