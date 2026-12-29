import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Palette, X } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { useAppearance, saveAppearance, useSystemDark } from '../skins/appearance';
import { useGlassRim } from '../skins/glassOptics';
import { useLiquidGlassController } from '../skins/useLiquidGlass';
import { colorModes, getLook, luminance, names, readable, skinPalette, skins, type ColorMode } from '../skins/model';

export function useLibraryMaterial(still:boolean,hidden:boolean){
  const prefs=useAppearance();
  const root=useRef<HTMLDivElement>(null);
  const rim=useRef<HTMLCanvasElement>(null);
  const requested=prefs.skin==='glass'&&!hidden;
  const [accepted,setAccepted]=useState(false);
  const glass=requested&&accepted;
  const look=getLook(prefs,'panel');
  useLiquidGlassController(glass);
  useGlassRim(root,rim,glass&&!still,look.light);
  useEffect(()=>{
    const media=window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
    const html=document.documentElement;
    let serial=0;
    const update=()=>{
      const n=++serial;
      const enabled=requested&&!media.matches;
      setAccepted(false);
      delete html.dataset.libraryGlass;
      // 浏览器只能折射演示壁纸。Windows 要等宿主确认模糊可用再透出桌面。
      if(USE_MOCK){setAccepted(enabled);return;}
      void invokeCmd('library_glass',{enabled}).then(ok=>{
        if(serial===n&&enabled&&ok){
          html.dataset.libraryGlass='true';
          setAccepted(true);
        }
      }).catch(()=>{ /* 系统不支持窗口模糊时保留实底。 */ });
    };
    update();
    media.addEventListener('change',update);
    return ()=>{serial++;media.removeEventListener('change',update);delete html.dataset.libraryGlass;};
  },[requested]);
  return {root,rim,glass,hiddenPages:prefs.hiddenPages};
}

export function SkinPicker({settings}:{settings:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const p=useAppearance();
  const dark=useSystemDark();
  const [failed,error]=useState(false);
  const set=(next:typeof p)=>error(!saveAppearance(next));
  return <>
    <button aria-label="切换皮肤" title={'切换皮肤 · '+skins[p.skin].name} onClick={()=>dialog.current?.showModal()}><Palette/><span>切换皮肤</span></button>
    <dialog ref={dialog} aria-label="皮肤与明暗" className="lb-dialog lb-skin-picker" onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
      <div><header><h2>皮肤与明暗</h2><button className="lb-icon" aria-label="关闭" onClick={()=>dialog.current?.close()}><X/></button></header>
        <small>{p.linked?'主窗口、桌面清单和灵动岛同步切换。':'主窗口跟随桌面清单，灵动岛保留单独调色。'}</small>
        <div className="lb-samples">{names.map(s=>{
          const next={...p,skin:s};
          const look=getLook(next,'panel');
          const {base,accent}=skinPalette(s,look,p.colorMode,dark);
          const sample={'--sample-base':base,'--sample-accent':readable(base,accent),
            '--sample-ribbon':look.ribbon,'--sample-label':look.label,'--sample-red':look.red,
            '--sample-sun':look.sun+'%', '--sample-mountains':luminance(base)>.179?'var(--sk-mountains)':'var(--sk-mountains-dark)'};
          return <button key={s} data-sample={s} aria-pressed={s===p.skin} onClick={()=>set(next)}>
            <i aria-hidden="true" style={sample as CSSProperties}/>{skins[s].name}{s===p.skin&&<Check size={15} aria-hidden/>}
          </button>;
        })}</div>
        <div className="lb-tabs" role="group" aria-label="明暗模式">
          {(Object.keys(colorModes) as ColorMode[]).map(mode=><button key={mode} aria-pressed={p.colorMode===mode} onClick={()=>set({...p,colorMode:mode})}>{colorModes[mode]}</button>)}
        </div>
        {failed&&<p role="alert">外观未保存，请检查本机存储空间。</p>}
        <button className="lb-link" onClick={()=>{dialog.current?.close();settings();}}>调整材质、配色与完成手势</button>
      </div>
    </dialog>
  </>;
}
