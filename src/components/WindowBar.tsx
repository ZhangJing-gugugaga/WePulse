import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Activity } from 'lucide-react';
import { USE_MOCK } from '../ipc/client';
import '../skins/windowChrome.css';
import '../skins/picker.css';

type Action = 'minimize' | 'toggleMaximize' | 'close';

export function WindowBar({title,children}:{title:string;children?:ReactNode}){
  const [full,setFull]=useState(false);
  const [error,setError]=useState('');
  const sequence=useRef(0);
  const refresh=useCallback(()=>{
    const ticket=++sequence.current;
    void getCurrentWindow().isMaximized().then(value=>{
      if(sequence.current===ticket)setFull(value);
    }).catch(()=>{});
  },[]);
  useEffect(()=>{
    if(USE_MOCK)return;
    // Windows 快速还原时 WebView 可能合并 resize，等宿主处理完双击后再核对一次。
    let timer:number|undefined;
    const checkDoubleClick=(event:MouseEvent)=>{
      if(event.detail!==2||!(event.target instanceof Element)||!event.target.hasAttribute('data-tauri-drag-region'))return;
      window.clearTimeout(timer);
      timer=window.setTimeout(refresh,240);
    };
    refresh();
    window.addEventListener('resize',refresh);
    window.addEventListener('focus',refresh);
    window.addEventListener('mousedown',checkDoubleClick,true);
    return ()=>{
      sequence.current++;
      window.clearTimeout(timer);
      window.removeEventListener('resize',refresh);
      window.removeEventListener('focus',refresh);
      window.removeEventListener('mousedown',checkDoubleClick,true);
    };
  },[refresh]);
  async function run(action:Action){
    setError('');
    if(USE_MOCK){
      if(action==='toggleMaximize')setFull(old=>!old);
      return;
    }
    try{
      const current=getCurrentWindow();
      await current[action]();
      if(action==='toggleMaximize')refresh();
    }catch{setError('窗口操作未完成，请重试');}
  }
  const control=(action:Action,label:string,path:string)=>
    <button type="button" key={action} title={label} aria-label={label} data-action={action} onClick={()=>void run(action)}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
        <path d={path}/>
      </svg>
    </button>;
  return <header className="wp-windowbar" data-full={full} data-tauri-drag-region>
    <span className="wp-wordmark">
      <span className="wp-window-symbol"><Activity size={18} strokeWidth={2.55}/></span>WePulse
    </span>
    {children}
    <span className="wp-window-title">{title}</span>
    {error&&<small role="alert">{error}</small>}
    <div className="wp-window-actions" role="group" aria-label="窗口控制">
      {control('minimize','最小化','M3 8.5H13')}
      {control('toggleMaximize',full?'还原窗口':'最大化',full
        ?'M5 4V3.7Q5 2.5 6.25 2.5H12Q13.5 2.5 13.5 4V9.75Q13.5 11 12.3 11H12 M4 5.5H9Q10.5 5.5 10.5 7V12Q10.5 13.5 9 13.5H4Q2.5 13.5 2.5 12V7Q2.5 5.5 4 5.5Z'
        :'M4.5 3H11.5Q13 3 13 4.5V11.5Q13 13 11.5 13H4.5Q3 13 3 11.5V4.5Q3 3 4.5 3Z')}
      {control('close','关闭窗口','M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5')}
    </div>
  </header>;
}
