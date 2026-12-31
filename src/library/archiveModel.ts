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
