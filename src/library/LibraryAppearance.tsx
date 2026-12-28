import { useEffect, useRef, useState } from 'react';
import { Check, Palette, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import { useAppearance, saveAppearance } from '../skins/appearance';
import { useGlassRim } from '../skins/glassOptics';
import { colorModes, getLook, names, skins, type ColorMode } from '../skins/model';

export function useLibraryMaterial(still:boolean,hidden:boolean){
  const prefs=useAppearance();
  const root=useRef<HTMLDivElement>(null);
  const rim=useRef<HTMLCanvasElement>(null);
  const glass=prefs.skin==='glass';
  const look=getLook(prefs,'panel');
  useGlassRim(root,rim,glass&&!still&&!hidden,look.light);
  useEffect(()=>{
    const media=window.matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)');
    const html=document.documentElement;
    let serial=0;
    const update=()=>{
      const n=++serial;
      const enabled=glass&&!media.matches&&!hidden;
      delete html.dataset.libraryGlass;
      void invokeCmd('library_glass',{enabled}).then(ok=>{
        if(serial===n&&enabled&&ok)html.dataset.libraryGlass='true';
      }).catch(()=>{ /* 系统不支持窗口模糊时保留实底。 */ });
    };
    update();
    media.addEventListener('change',update);
    return ()=>{serial++;media.removeEventListener('change',update);delete html.dataset.libraryGlass;};
  },[glass,hidden]);
  return {root,rim,glass,hiddenPages:prefs.hiddenPages};
}

export function SkinPicker({settings}:{settings:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const p=useAppearance();
  const [failed,error]=useState(false);
  const set=(next:typeof p)=>error(!saveAppearance(next));
  return <>
    <button aria-label="切换皮肤" title={'切换皮肤 · '+skins[p.skin].name} onClick={()=>dialog.current?.showModal()}><Palette/><span>切换皮肤</span></button>
    <dialog ref={dialog} aria-label="皮肤与明暗" className="lb-dialog lb-skin-picker" onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
      <div><header><h2>皮肤与明暗</h2><button className="lb-icon" aria-label="关闭" onClick={()=>dialog.current?.close()}><X/></button></header>
        <small>随桌面清单、灵动岛同步切换，选择后立即生效。</small>
        <div className="lb-samples">{names.map(s=><button key={s} data-sample={s} aria-pressed={s===p.skin} onClick={()=>set({...p,skin:s})}>
          <i aria-hidden="true"/>{skins[s].name}{s===p.skin&&<Check size={15} aria-hidden/>}
        </button>)}</div>
        <div className="lb-tabs" role="group" aria-label="明暗模式">
          {(Object.keys(colorModes) as ColorMode[]).map(mode=><button key={mode} aria-pressed={p.colorMode===mode} onClick={()=>set({...p,colorMode:mode})}>{colorModes[mode]}</button>)}
        </div>
        {failed&&<p role="alert">外观未保存，请检查本机存储空间。</p>}
        <button className="lb-link" onClick={()=>{dialog.current?.close();settings();}}>调整材质、配色与完成手势</button>
      </div>
    </dialog>
  </>;
}
