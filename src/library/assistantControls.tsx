import { useEffect, useRef, useState } from 'react';
import { AtSign, Check, ChevronDown, History, Search, Trash2, UserRound, UsersRound, X } from 'lucide-react';
import type { GroupView } from '../ipc/contract';
import { chatKind, filterChats } from '../lib/conversations';
import type { AssistantScope } from './assistantTypes';
import { currentPeriod } from './analyticsTools';

export const dates = (period: 'today' | '7' | '30') => {
  const { from, to } = currentPeriod(period);
  return { from: from!, to: to! };
};

export function scopeNames(scope: AssistantScope, groups: GroupView[]) {
  return scope.groupIds.map(id => groups.find(g => g.id === id)?.name || '未命名会话').join('、');
}

type RangeProps = {
  groups: GroupView[];
  scope: AssistantScope;
  change: (scope: AssistantScope) => void;
  picker: boolean;
  toggle: (show: boolean) => void;
  returnToQuestion: () => void;
  recent: AssistantScope[];
  forget: (all: boolean) => void;
  allowForget: boolean;
  disabled: boolean;
};

export function AssistantControls({ groups, scope, change, picker, toggle, returnToQuestion, recent, forget, allowForget, disabled }: RangeProps) {
  const [query, setQuery] = useState('');
  const [showRecent, setShowRecent] = useState(false);
  const element = useRef<HTMLDivElement>(null);
  const list = filterChats(groups, 'all', query);
  const pick = (id: string) => {
    const groupIds = scope.groupIds.includes(id) ? scope.groupIds.filter(s => s !== id) : [...scope.groupIds, id].sort();
    change({ ...scope, groupIds });
    toggle(false);
    returnToQuestion();
  };
  useEffect(() => {
    if (!picker && !showRecent) return;
    if (picker) { setShowRecent(false); setQuery(''); }
    const close = () => { toggle(false); setShowRecent(false); };
    const outside = (e: PointerEvent) => { if (!element.current?.contains(e.target as Node)) close(); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); returnToQuestion(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [picker, showRecent, toggle, returnToQuestion]);

  return <fieldset className="as-controls" disabled={disabled}>
    <div className="as-targets" ref={element}>
      <button className="lib-btn" onClick={() => toggle(!picker)} aria-expanded={picker} aria-label="选择群聊或私聊">
        <AtSign size={16}/> 选会话 <ChevronDown size={13}/>
      </button>
      {scope.groupIds.map(id => {
        const name = groups.find(g => g.id === id)?.name;
        return <button key={id} className="as-tag" title={'移除 ' + name} onClick={() => pick(id)}>
          <span>{name}</span><X size={12}/>
        </button>;
      })}
      <button className="lib-btn as-recent" aria-expanded={showRecent} onClick={() => { toggle(false); setShowRecent(v => !v); }}>
        <History size={16}/> 本机记忆
      </button>
      {picker && <div className="as-menu">
        <label><Search size={15}/><input autoFocus placeholder="搜索群聊或私聊" aria-label="搜索群聊或私聊" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            const first = list[0];
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && first && (scope.groupIds.includes(first.id) || scope.groupIds.length < 6)) pick(first.id);
          }}/></label>
        <small>最多选 6 个会话 · 已选 {scope.groupIds.length} 个</small>
        {!list.length && <p>没有匹配的已勾选会话</p>}
        {list.map(group => {
          const selected = scope.groupIds.includes(group.id);
          const Icon = chatKind(group) === 'group' ? UsersRound : UserRound;
          return <button key={group.id} aria-pressed={selected} disabled={!selected && scope.groupIds.length >= 6} onClick={() => pick(group.id)}>
            <Icon size={16}/><span>{group.name}</span>{selected && <Check size={16}/>}
          </button>;
        })}
      </div>}
      {showRecent && <div className="as-menu as-threads">
        <strong>本机记忆</strong>
        <small>仅保存勾选「记住问答」的内容。每个账号最近 20 个范围，各保留 12 轮。</small>
        {recent.length === 0 && <p>暂无可打开的记忆</p>}
        {recent.map(item => <button key={JSON.stringify(item)} onClick={() => { change(item); setShowRecent(false); }}>
          <span>{scopeNames(item, groups)}<small>{item.from} 至 {item.to}{item.keyword && ' · ' + item.keyword}</small></span>
        </button>)}
        <button disabled={!allowForget} onClick={() => { setShowRecent(false); forget(false); }}><Trash2 size={14}/>清除当前范围</button>
        <button disabled={!allowForget} onClick={() => { setShowRecent(false); forget(true); }}><Trash2 size={14}/>清除本账号全部记忆</button>
      </div>}
    </div>
    <div className="as-period">
      <div className="as-presets">{(['today', '7', '30'] as const).map(period => {
        const range = dates(period);
        return <button key={period} aria-pressed={scope.from === range.from && scope.to === range.to}
          onClick={() => change({ ...scope, ...range })}>{period === 'today' ? '今天' : '近' + period + '天'}</button>;
      })}</div>
      <label><input type="date" aria-label="起始日期" value={scope.from} onChange={e => change({ ...scope, from: e.target.value })}/>
        至 <input type="date" aria-label="结束日期" value={scope.to} onChange={e => change({ ...scope, to: e.target.value })}/></label>
      <label className="as-keyword"><Search size={14}/><input type="search" aria-label="只看含关键词的原话" maxLength={80}
        placeholder="筛选原话关键词" value={scope.keyword} onChange={e => change({ ...scope, keyword: e.target.value })}/></label>
    </div>
  </fieldset>;
}
