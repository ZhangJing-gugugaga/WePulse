import { useState } from 'react';
import type { GroupView } from '../ipc/contract';

interface Props {
  label:string;
  groups:GroupView[];
  selected:string[];
  change:(ids:string[])=>void;
  disabled?:boolean;
}

export function SessionChoices({label,groups,selected,change,disabled}:Props){
  const [keyword,setKeyword]=useState('');
  const needle=keyword.trim().toLocaleLowerCase();
  const matches=groups.filter(g=>g.name.toLocaleLowerCase().includes(needle));
  const checked=new Set(selected);
  return <>
    <input aria-label={label} placeholder="搜索已选会话" value={keyword} onChange={e=>setKeyword(e.target.value)}/>
    <div className="lb-choices">{matches.map(g=><label key={g.id}>
      <input type="checkbox" checked={checked.has(g.id)} disabled={disabled}
        onChange={e=>change(e.target.checked?[...selected,g.id]:selected.filter(id=>id!==g.id))}/>{g.name}
    </label>)}
      {!matches.length&&<small>没有匹配的已选会话</small>}
    </div>
  </>;
}
