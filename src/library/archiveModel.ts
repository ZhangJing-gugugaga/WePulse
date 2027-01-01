import type {LibraryMessage} from '../ipc/contract';

export const archiveTitles={moments:'朋友圈',favorites:'微信收藏',media:'聊天媒体'};
export type ArchiveSection=keyof typeof archiveTitles;
export type ArchiveMedia={mime:string;size:number;handle:string;transcript?:string;live?:boolean};

export function mediaSlides(files:ArchiveMedia[]){
  const slides:{still:ArchiveMedia;clip?:ArchiveMedia}[]=[];
  for(let i=0;i<files.length;i++){
    const still=files[i]!, next=files[i+1];
    if(still.live&&still.mime.startsWith('image/')&&next?.mime.startsWith('video/')){
      slides.push({still,clip:next});
      i++;
    }else slides.push({still});
  }
  return slides;
}

export function wallItems(messages:LibraryMessage[]){
  // 实况只在同一条消息内配对。每项保留原话，翻页后仍用对应的消息编号核验。
  const slides:(ReturnType<typeof mediaSlides>[number]&{message:LibraryMessage;key:string})[]=[];
  const days=new Map<string,{indices:number[];missing:LibraryMessage[]}>();
  for(const message of messages){
    const date=new Date(message.sentAtLocal);
    const label=Number.isNaN(date.getTime())?'日期未知':date.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
    const day=days.get(label)??{indices:[],missing:[]};
    days.set(label,day);
    const start=slides.length;
    if(!message.withdrawn&&message.attachment){
      for(const slide of mediaSlides(message.attachment.files)){
        if(!/^(image|video)\//.test(slide.still.mime))continue;
        day.indices.push(slides.length);
        slides.push({...slide,message,key:message.id+':'+slide.still.handle});
      }
    }
    if(slides.length===start)day.missing.push(message);
  }
  return {days,slides};
}
export type ArchiveEntry={
  id:string;username:string;author:string;day:string;timestamp:number;text:string;kind:string;likes:string[];comments:string[];
  media:ArchiveMedia[];missing:number;
  sourceChat?:string;parts?:{author:string;text:string}[];
};
export type ArchiveQuery={entryId?:string;keyword?:string;username?:string;from?:string;to?:string;offset?:number;format?:string;includeMedia?:boolean};
export type ArchiveRequest={action:'import'|'list'|'export'|'clear';section:ArchiveSection;query?:ArchiveQuery}
  | {action:'saveAttachment';section:ArchiveSection;query:ArchiveQuery & {mediaHandle:string;messageId?:number}}
  | {action:'transcript';section:ArchiveSection;query:ArchiveQuery & {voiceHandle:string;transcript:string;messageId?:number}};
export type Feed={avatars?:number;authors:Record<string,string>;days:Record<string,number>;total:number;count:number;items:ArchiveEntry[];links?:Record<string,number>};
export type ArchiveResult=Feed|{count:number;name?:string;added?:number;missing?:number;avatars?:number;skippedAvatars?:number}|null;

export function monthDays(month:string){
  const [year,m]=month.split('-').map(Number) as [number,number];
  const count=new Date(year,m,0).getDate();
  const skip=(new Date(year,m-1,1).getDay()+6)%7;
  return Array.from({length:skip+count},(_,i)=>i<skip?'':month+'-'+String(i-skip+1).padStart(2,'0'));
}
export function shiftMonth(month:string,by:number){
  const [year,m]=month.split('-').map(Number) as [number,number];
  const date=new Date(year,m+by-1,1);
  return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0');
}
