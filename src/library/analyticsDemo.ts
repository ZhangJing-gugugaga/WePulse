// 仅供 --mode mock，在合成消息中沿用原消息 ID，保证从图表可跳回同一个例子。
import type {AnalyticsQuery, AnalyticsReport, AnalyticsSave, ContactStat, TimelineItem} from './analyticsTypes';
import {invokeCmd} from '../ipc/client';
import {chatKind} from '../lib/conversations';
import {dateKey} from './analyticsTools';

export async function analyticsDemo(query: AnalyticsQuery): Promise<AnalyticsReport> {
  const [config, messages] = await Promise.all([invokeCmd('cfg_get',{}), invokeCmd('msg_search',{limit:500})]);
  const result: AnalyticsReport = {
    signature: 'mock', sent:0, received:0, unknown:0, invalidTime:0, mentions:0, mentionAll:0, openedMine:0, openedPeer:0,
    myWait:{count:0, seconds:0}, peerWait:{count:0, seconds:0}, hours:Array(24).fill(0), weekdays:Array(7).fill(0),
    days:{}, types:{}, people:[], members:[], memberTotal:0, phrases:[], phraseTruncated:false, timeline:[],
    tasks:{active:0,done:0,followUp:0},
  };
  const people = new Map<string,ContactStat>();
  const monthly=new Map<number,Map<string,{name:string;messages:number;firstId:number}>>();
  const segments = new Map<string, TimelineItem>();
  const first = new Map<number, {mine?:number; peer?:number}>();
  for (const m of messages.items.slice().reverse()) {
    const g = config.groups.find(g=>g.id===m.groupId);
    if(!g || !g.selected || g.paused || m.isSystem || m.withdrawn || ['intelOnly','paused'].includes(g.policy)
      || query.excluded.includes(g.id) || (query.groupId && query.groupId!==g.id)) continue;
    if (query.yearReview && g.id.startsWith('gh_')) continue;
    if ((query.scope==='private'||query.scope==='group') && chatKind(g)!==query.scope) continue;
    const d = new Date(m.sentAtLocal), at = Math.floor(d.getTime()/1000), day=dateKey(d);
    if ((query.from && day < query.from) || (query.to && day > query.to)) continue;
    const sender = m.senderName || g.name;
    const aliases=g.myAliases.length ? g.myAliases : config.identity?.myAliases ?? [];
    const mine = aliases.includes(sender) || sender==='我' || sender==='阿远';
    const group = chatKind(g)==='group';
    const person = people.get(g.id) ?? {groupId:g.id,name:g.name,sent:0,received:0,firstAt:at,firstId:m.id,
      lastAt:at,lastId:m.id,openedMine:0,openedPeer:0,myWait:{count:0,seconds:0},peerWait:{count:0,seconds:0},mentions:0,isGroup:group};
    people.set(g.id,person);
    person.lastAt=at;
    person.lastId=m.id;
    const side = mine ? 'sent' : 'received';
    result[side]++;
    person[side]++;
    if(m.hasTodo) result.tasks.active++;
    const hour=d.getHours(),weekday=(d.getDay()+6)%7;
    result.hours[hour]=(result.hours[hour]??0)+1;
    result.weekdays[weekday]=(result.weekdays[weekday]??0)+1;
    result.days[day]=(result.days[day]??0)+1;
    if (query.groupId) {
      result.dayAnchors ??= {};
      (result.dayAnchors[day] ??= [m.id,m.id])[1] = m.id;
    }
    result.types['文字']=(result.types['文字']??0)+1;
    const event:TimelineItem = {kind:'session', id:m.id,groupId:g.id,name:g.name,sender,at,end:at,excerpt:m.text,
      sent:0,received:0,mine,myWait:null,peerWait:null};
    if(group){
      let member=result.members.find(p=>p.name===sender);
      if (!member) {member={name:sender,count:0,lastId:m.id,mine};result.members.push(member);}
      member.count++;member.lastId=m.id;
      const tags = Array.from(m.text.matchAll(/(?:^|[^\p{L}\p{N}_])@([\p{L}\p{N}_]+)/gu),hit=>hit[1]);
      const all=tags.includes('所有人')||tags.includes('全体成员');
      if(!mine && (all || aliases.some(n=>tags.includes(n)))){
        event.kind=all?'mentionAll':'mention'; event.received++;
        result.timeline.push(event);person.mentions++;
        if(all)result.mentionAll++;else result.mentions++;
      }
      continue;
    }
    if(query.yearReview){
      const month=d.getMonth()+1;
      const chats=monthly.get(month)??new Map();
      const current=chats.get(g.id)??{name:g.name,messages:0,firstId:m.id};
      current.messages++;
      chats.set(g.id,current);
      monthly.set(month,chats);
    }
    let segment=segments.get(g.id);
    if(!segment || at-segment.end>300){
      segments.set(g.id,event);
      result.timeline.push(event);
      segment=event;
      const who=mine?'openedMine':'openedPeer';
      person[who]++;result[who]++;
    }
    const times=first.get(segment.id)??{};
    first.set(segment.id,times);
    times[mine?'mine':'peer']??=at;
    const other=times[mine?'peer':'mine'];
    const key=mine?'myWait':'peerWait';
    if(other!==undefined && segment[key]===null){
      const wait=at-other;
      segment[key]=wait;result[key].seconds+=wait;result[key].count++;person[key].count++;person[key].seconds+=wait;
    }
    segment.end=at;segment[side]++;
  }
  if(query.yearReview){
    const months=Array.from(monthly,([month,chats])=>{
      const [,top]=Array.from(chats).sort(([a,x],[b,y])=>y.messages-x.messages||a.localeCompare(b))[0]!;
      return {month,...top};
    });
    result.annual={months,posts:0,likes:0,comments:0};
  }
  result.timeline.reverse();
  result.people=Array.from(people.values()).sort((a,b)=>b.sent+b.received-a.sent-a.received);
  result.members.sort((a,b)=>b.count-a.count);
  result.memberTotal=result.members.length;
  if(query.repliesOnly && query.scope==='footprint' && !query.yearReview){
    const candidates=async(replyDirection:'mine'|'followUp')=>{
      const matches=await invokeCmd('msg_search',{replyDirection,limit:500});
      const items=matches.items.flatMap(m=>{
        const date=new Date(m.sentAtLocal),day=dateKey(date),person=people.get(m.groupId);
        if(!person||m.withdrawn||m.hasTodo||(query.from&&day<query.from)||(query.to&&day>query.to))return [];
        return [{id:m.id,groupId:m.groupId,name:person.name,sender:m.senderName??'',
          at:Math.floor(date.getTime()/1000),excerpt:Array.from(m.text).slice(0,160).join('')}];
      });
      return {items,total:items.length};
    };
    result.replies={mine:await candidates('mine'),followUp:await candidates('followUp')};
  }
  return result;
}

export function saveDemo(file: AnalyticsSave) {
  const a = document.createElement('a');
  const blob = new Blob([new Uint8Array(file.bytes)]);
  a.href=URL.createObjectURL(blob);
  a.download='WePulse-示例.'+file.format;
  a.click();
  window.setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  return true;
}
