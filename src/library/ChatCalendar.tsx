import { useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { LibraryCalendar } from '../ipc/contract';
import { monthDays } from './archiveModel';
import { count, dateKey } from './analyticsTools';
import { readableError } from './libraryModel';

type Props = {groupId:string; at?:string|null; revision:number; locate:(id:number)=>void};

export function ChatCalendar({groupId,at,revision,locate}:Props) {
  const [open,setOpen]=useState(false);
  return <>
    <button className="lb-icon lb-calendar-key" aria-label="按日期跳转" title="按日期跳转"
      aria-haspopup="dialog" popoverTarget="chat-calendar"><CalendarDays/></button>
    <section id="chat-calendar" popover="auto" className="lb-calendar" role="dialog" aria-label="聊天日历"
      onToggle={e=>setOpen(e.newState==='open')}>
      {open&&<Month key={groupId} {...{groupId,at,revision,locate}}/>}
    </section>
  </>;
}

function Month({groupId,at,revision,locate}:Props) {
  const [month,setMonth]=useState(()=>(at||dateKey(new Date())).slice(0,7));
  const [data,show]=useState<LibraryCalendar>();
  const [error,fail]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let live=true;
    show(undefined);
    fail('');
    invokeCmd('library_calendar',{groupId,month}).then(d=>{
      if(live)show(d);
    }).catch(e=>{if(live)fail(readableError(e));});
    return ()=>{live=false;};
  },[groupId,month,revision,attempt]);
  const active=Object.values(data?.days??{});
  return <>
    <header>
      <button className="lb-icon" disabled={!data?.earlier} aria-label="上一个有消息的月份"
        title={data?.earlier||'没有更早的消息'} onClick={()=>data?.earlier&&setMonth(data.earlier)}><ChevronLeft/></button>
      <strong aria-live="polite">{month.replace('-',' 年 ')} 月</strong>
      <button className="lb-icon" disabled={!data?.later} aria-label="下一个有消息的月份"
        title={data?.later||'没有更晚的消息'} onClick={()=>data?.later&&setMonth(data.later)}><ChevronRight/></button>
    </header>
    <div className="lb-month" aria-busy={!data&&!error}>
      {Array.from('一二三四五六日').map(d=><small key={d}>{d}</small>)}
      {monthDays(month).map((date,i)=>{
        if(!date)return <span key={i}/>;
        const day=data?.days[date];
        const label=date+' · '+count(day?.count||0)+' 条消息';
        return <button key={date} disabled={!day} aria-label={label} title={label}
          onClick={()=>day&&locate(day.first)}>{Number(date.slice(-2))}
          {day&&<small>{day.count>999?'999+':day.count}</small>}
        </button>;
      })}
    </div>
    {error?<p role="alert">{error} <button className="lb-link" onClick={()=>retry(n=>n+1)}>重试</button></p>
      :<footer role="status">{!data?'正在查找本月记录…':active.length
        ?count(active.reduce((n,d)=>n+d.count,0))+' 条消息 · 选一天查看首条原话'
        :'这个月没有可查看的消息'}</footer>}
  </>;
}
