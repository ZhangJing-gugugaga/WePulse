import { useEffect, useState } from 'react';
import { CircleUserRound, UsersRound } from 'lucide-react';
import { invokeCmd } from '../ipc/client';

// 同一屏里的重复发言共享一张图片，离开页面或锁定后释放。
const photos=new Map<string,{refs:number;ready:Promise<string>}>();

function Picture({handle}:{handle:string}){
  const [src,setSrc]=useState('');
  useEffect(()=>{
    let live=true;
    let photo=photos.get(handle);
    if(!photo){
      const ready=invokeCmd('library_media',{handle:'avatar-'+handle})
        .then(bytes=>bytes.byteLength?URL.createObjectURL(new Blob([bytes])):'').catch(()=>'');
      photo={refs:0,ready};
      photos.set(handle,photo);
    }
    photo.refs++;
    void photo.ready.then(url=>{if(live)setSrc(url);});
    return ()=>{
      live=false;
      if(--photo.refs===0){
        photos.delete(handle);
        void photo.ready.then(url=>{if(url)URL.revokeObjectURL(url);});
      }
    };
  },[handle]);
  return src?<img src={src} alt="" decoding="async" onError={()=>setSrc('')}/>:null;
}

export function Avatar({name,group,handle}:{name:string;group?:boolean;handle?:string}){
  const seed=Array.from(name).reduce((a,c)=>a+c.charCodeAt(0),0);
  return <i aria-hidden className={'lb-avatar tone-'+seed%6}>
    {group?<UsersRound size={19}/>:Array.from(name)[0]||<CircleUserRound/>}
    {handle&&<Picture key={handle} handle={handle}/>}
  </i>;
}
