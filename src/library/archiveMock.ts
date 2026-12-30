import type { ArchiveEntry,ArchiveRequest,ArchiveResult } from './archiveModel';
const cleared=new Set<string>();
export function archiveMock({section,action,query:q={}}:ArchiveRequest):ArchiveResult{
  if(action==='clear')cleared.add(section);
  if(action==='import')cleared.delete(section);
  const moments=section==='moments';
  const entries:ArchiveEntry[]=(cleared.has(section)?[]:[
    ['小林','2026-12-22','一起在江边走过的这个冬天，值得留一张合影。','好呀，周末把照片整理一下。'],
    ['阿南','2026-12-19','样书今天到啦，封面选了大家一起调过的松石绿。','记得留一本给我！'],
    ['小林','2026-11-30','把忙碌的十一月收进相册。','']
  ]).map(([name,day,body,reply],i)=>({
    id:String(i),username:name!,author:name!,day:day!,timestamp:Date.parse(day+'T14:15:00')/1000,
    text:moments?body!:section==='media'?'[语音转写] 记得带上样书。':'笔记 · '+body,kind:'',
    ...(section==='favorites'&&i===0?{text:'样书校对安排',kind:'聊天记录',sourceChat:'编辑部',
      parts:[{author:'小林',text:'扉页还有两处标点要检查。'},{author:'阿南',text:'周五前把校样寄给印厂。'}]}:{}),
    likes:moments?['小雨','安然']:[],comments:moments&&reply?['小雨：'+reply]:[],media:[],missing:section==='media'?1:0,
  }));
  const hits=entries.filter(e=>(!q.entryId||e.id===q.entryId)&&(!q.username||q.username===e.username)&&(!q.keyword||[e.author,e.text,e.sourceChat,...(e.parts??[]).flatMap(p=>[p.author,p.text]),...e.comments,...e.likes].join(' ').includes(q.keyword)));
  const items=hits.filter(e=>(!q.from||e.day>=q.from)&&(!q.to||e.day<=q.to));
  if(action!=='list')return {count:items.length};
  return {items,authors:Object.fromEntries(entries.map(e=>[e.username,e.author])),days:Object.fromEntries(hits.map(e=>[e.day,1])),total:entries.length,count:items.length};
}
