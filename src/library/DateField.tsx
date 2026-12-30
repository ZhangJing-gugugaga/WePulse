import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { monthDays, shiftMonth } from './archiveModel';
import { dateKey } from './analyticsTools';
import { toIsoLocal } from '../lib/format';

type Props={label:string;value:string;change:(value:string)=>void;min?:string;max?:string;withTime?:boolean};

function clockOptions(count:number){
  return Array.from({length:count},(_,n)=><option key={n}>{String(n).padStart(2,'0')}</option>);
}

export function DateField({label,value,change,min,max,withTime=false}:Props){
  const id=useId();
  const trigger=useRef<HTMLButtonElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  const [day,setDay]=useState('');
  const [draft,edit]=useState('');
  const [clock,setClock]=useState('');
  const display=value.replace('T',' ');
  const focusDay=(date:string)=>{setDay(date);edit(date);};
  const today=dateKey(new Date());
  const bound=(date:string)=>min&&date<min?min:max&&date>max?max:date;
  const month=day.slice(0,7);
  const valid=draft===day;
  const choose=(date:string)=>{
    panel.current?.hidePopover();
    change(date&&withTime?date+'T'+clock:date);
    trigger.current?.focus({preventScroll:true});
  };
  const pick=withTime?focusDay:choose;
  // 日历在顶层显示，窄窗和靠近窗口边缘的筛选栏都要能看到完整日期。
  const open=!!day;
  useLayoutEffect(()=>{
    const box=panel.current, button=trigger.current;
    if(!open||!box||!button)return;
    const fit=()=>{
      const r=button.getBoundingClientRect();
      const below=r.bottom+6;
      const above=r.top-box.offsetHeight-6;
      const y=below+box.offsetHeight<=innerHeight-8||above<8&&r.top<innerHeight/2?below:above;
      box.style.left=Math.max(8,Math.min(r.left,innerWidth-box.offsetWidth-8))+'px';
      box.style.top=Math.max(8,Math.min(y,innerHeight-box.offsetHeight-8))+'px';
    };
    fit();
    const resize=new ResizeObserver(fit);
    resize.observe(box);
    window.addEventListener('resize',fit);
    window.addEventListener('scroll',fit,true);
    box.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus({preventScroll:true});
    return ()=>{resize.disconnect();window.removeEventListener('resize',fit);window.removeEventListener('scroll',fit,true);};
  },[open]);
  const move=(by:number)=>{
    const target=shiftMonth(month,by);
    if(!/^\d{4}-\d{2}$/.test(target))return;
    const last=monthDays(target).at(-1)!;
    const candidate=target+day.slice(7);
    focusDay(bound(candidate>last?last:candidate));
  };
  const keys=(event:KeyboardEvent)=>{
    const d=new Date(day+'T12:00:00');
    const weekDay=(d.getDay()+6)%7;
    const delta:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-weekDay,End:6-weekDay};
    if(event.key==='PageUp'||event.key==='PageDown'){
      move((event.key==='PageUp'?-1:1)*(event.shiftKey?12:1));
    }else if(Object.hasOwn(delta,event.key)){
      d.setDate(d.getDate()+delta[event.key]!);
      if(d.getFullYear()>=1000&&d.getFullYear()<=9999)focusDay(bound(dateKey(d)));
    }else return;
    event.preventDefault();
    requestAnimationFrame(()=>panel.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus());
  };
  return <>
    <button type="button" className="lib-btn lb-date-field" ref={trigger} popoverTarget={id}
      aria-haspopup="dialog" aria-label={label} aria-description={display||'未选择'} title={label}>
      <CalendarDays/>{display||label}
    </button>
    <div popover="auto" id={id} ref={panel} role="dialog" aria-label={label} className="lb-calendar lb-date-pop"
      onToggle={e=>{
        if(e.newState==='closed'){focusDay('');return;}
        const initial=value||(withTime?toIsoLocal(new Date(Date.now()+3600000)):dateKey(new Date()));
        focusDay(bound(initial.slice(0,10)));
        if(withTime)setClock(initial.slice(11,16));
      }}>
      {day&&<>
        <header>
          <button type="button" className="lb-icon" aria-label="上个月" disabled={!!min&&month<=min.slice(0,7)} onClick={()=>move(-1)}><ChevronLeft/></button>
          <input type="date" aria-label="手动输入日期" value={draft} aria-invalid={!valid} required min={min||'1000-01-01'} max={max||'9999-12-31'}
            onChange={e=>{edit(e.target.value);if(e.target.validity.valid)setDay(e.target.value);}}
            onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(valid)choose(day);else e.currentTarget.reportValidity();}else if(e.altKey&&e.key==='ArrowDown')e.preventDefault();}}/>
          <button type="button" className="lb-icon" aria-label="下个月" disabled={!!max&&month>=max.slice(0,7)} onClick={()=>move(1)}><ChevronRight/></button>
        </header>
        <div className="lb-month" onKeyDown={keys}>
          {Array.from('一二三四五六日').map(d=><small key={d}>{d}</small>)}
          {monthDays(month).map((date,i)=>date?<button key={date} type="button" tabIndex={date===day?0:-1}
            aria-label={date} aria-current={date===today?'date':undefined} aria-pressed={date===(withTime?day:value)}
            data-active={day===date} disabled={date!==bound(date)} onClick={()=>pick(date)}>{Number(date.slice(-2))}</button>:<span key={i}/>)}
        </div>
        {withTime&&<div className="lb-clock">
          <span>时间</span>
          <select aria-label="小时" value={clock.slice(0,2)} onChange={e=>setClock(e.target.value+clock.slice(2))}>
            {clockOptions(24)}
          </select>
          <span>:</span>
          <select aria-label="分钟" value={clock.slice(3)} onChange={e=>setClock(clock.slice(0,3)+e.target.value)}>
            {clockOptions(60)}
          </select>
        </div>}
        <footer>
          <button type="button" className="lb-link" disabled={!value} onClick={()=>choose('')}>清除</button>
          <button type="button" className="lb-link" disabled={today!==bound(today)} onClick={()=>pick(today)}>今天</button>
          <button type="button" className="lib-btn primary" disabled={!valid} onClick={()=>choose(day)}>确定</button>
        </footer>
      </>}
    </div>
  </>;
}
