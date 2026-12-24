import { useLayoutEffect, useSyncExternalStore } from 'react';
import { getLook, initial, luminance, readable, readPrefs, skins, type Preferences, type Surface } from './model';
import { scenery, sceneryDark, texture } from './art';

const key='wepulse.appearance.v1';
function load(){
  try { return readPrefs(localStorage.getItem(key)); }
  catch { return initial; }
}
let current=load();
const listeners=new Set<()=>void>();
function subscribe(fn:()=>void) {
  listeners.add(fn);
  return ()=>{listeners.delete(fn)};
}
function publish(value:Preferences){
  current=value;
  listeners.forEach(fn=>fn());
}
// 同源 WebView2 窗口通过 storage 事件同步，创建新便签时直接读取最后一次快照。
window.addEventListener('storage',e=>{
  if(e.key===key || e.key===null) publish(load());
});
export function saveAppearance(value:Preferences) {
  try { localStorage.setItem(key,JSON.stringify(value)); }
  catch { return false; }
  publish(value);
  return true;
}
export const useAppearance=()=>useSyncExternalStore(subscribe,()=>current);

export function usePaint(windowName:Surface|'history') {
  const p=useAppearance();
  useLayoutEffect(()=>{
    const root=document.documentElement;
    const target=windowName==='history'?'settings':windowName;
    const o=getLook(p,target), skin=p.skin;
    const {base,accent}=o.colors[o.tone]!;
    const paint=[1,3,5].map(i=>parseInt(base.slice(i,i+2),16)).join(' ');
    const light=luminance(base)>(skin==='glass'?.36:.179);
    const fg=readable(base,light?(skin==='glass'?'#0a2231':'#162932'):(skin==='glass'?'#fafdff':'#faf9f3'));
    const a=readable(base,accent);
    Object.assign(root.dataset,{skin,finish:o.style,pale:light,guard:o.guard,method:p.method});
    root.style.colorScheme=light?'light':'dark';
    const vars={
      base, paint, fg, accent:a, on:luminance(a)>.179?'#071f29':'#fff',
      secondary:readable(base,light?'#1a3946':'#e4f2f7',5.5),
      muted:readable(base,light?'#355360':'#b8ced7',4.5),
      danger:readable(base,light?'#a52121':'#ffa8a7'),
      warn:readable(base,light?'#733c03':'#ffcc82'),
      ok:readable(base,light?'#085437':'#84e9b2'),
      density:o.density/100, light:o.light/100, ribbon:o.ribbon, pen:o.pen+'px',
      gap:o.gap+'px', label:o.label, sun:o.sun+'%', red:o.red, offset:o.offset+'px',
      size:(skins[skin].base+p.size)+'px', height:o.height+'px', hold:p.hold+'ms',
      turn:[150,230,360][o.motion]+'deg', spin:[345,310,238][o.motion]+'ms',
    };
    for(const [k,v] of Object.entries(vars)) root.style.setProperty('--sk-'+k,String(v));
    if(!root.style.getPropertyValue('--sk-grain'))
      root.style.setProperty('--sk-grain',texture());
    if(!root.style.getPropertyValue('--sk-mountains')) {
      root.style.setProperty('--sk-mountains',scenery());
      root.style.setProperty('--sk-mountains-dark',sceneryDark());
    }
  },[p,windowName]);
}
