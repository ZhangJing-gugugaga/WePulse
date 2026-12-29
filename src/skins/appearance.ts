import { useLayoutEffect, useSyncExternalStore } from 'react';
import { getLook, skinPalette, initial, luminance, readable, readPrefs, skins, type Preferences, type Surface } from './model';
import { scenery, sceneryDark, texture } from './art';
import { buildBridgeVars } from './palette';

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

const systemTone=window.matchMedia('(prefers-color-scheme: dark)');
function watchTone(update:()=>void){
  systemTone.addEventListener('change',update);
  return ()=>systemTone.removeEventListener('change',update);
}
export function useSystemDark(){
  return useSyncExternalStore(watchTone,()=>systemTone.matches);
}
export function usePaint(windowName:Surface|'history'|'library') {
  const p=useAppearance();
  const dark=useSystemDark();
  useLayoutEffect(()=>{
    const root=document.documentElement;
    const target=windowName==='history'?'settings':windowName==='library'?'panel':windowName;
    const o=getLook(p,target), skin=p.skin;
    const {base,accent}=skinPalette(skin,o,p.colorMode,dark);
    const paint=[1,3,5].map(i=>parseInt(base.slice(i,i+2),16)).join(' ');
    const light=luminance(base)>(skin==='glass'?.36:.179);
    const fg=readable(base,light?(skin==='glass'?'#0a2231':'#1c2b30'):(skin==='glass'?'#fafdff':'#faf8f0'));
    const a=readable(base,accent);
    Object.assign(root.dataset,{
      skin,
      scheme:p.colorMode,
      finish:o.style,
      pale:String(light),
      guard:String(o.guard),
      ornament:String(o.ornament !== false),
      method:p.method,
      view:p.detailed?'full':'simple',
      scrollbar:p.showScrollbar?'on':'off',
    });
    root.style.colorScheme=light?'light':'dark';
    const vars:Record<string,string|number>={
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
      printAngle:[0,45,90][o.motion]+'deg',
      rpmDur:[2.2,1.65,1.05][o.motion]+'s',
      ...buildBridgeVars(skin,o,{base,accent,fg,light}),
    };
    for(const [k,v] of Object.entries(vars)) {
      root.style.setProperty(k.startsWith('--') ? k : '--sk-'+k,String(v));
    }
    if(!root.style.getPropertyValue('--sk-grain'))
      root.style.setProperty('--sk-grain',texture());
    if(!root.style.getPropertyValue('--sk-mountains')) {
      root.style.setProperty('--sk-mountains',scenery());
      root.style.setProperty('--sk-mountains-dark',sceneryDark());
    }
  },[p,windowName,dark]);
}
