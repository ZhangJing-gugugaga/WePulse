import { useEffect, useId, useRef, useState } from 'react';
import { DateField } from './DateField';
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

export type AssistantMenu = 'button' | 'question' | 'recent' | null;

type RangeProps = {
  groups: GroupView[];
  scope: AssistantScope;
  change: (scope: AssistantScope) => void;
  menu: AssistantMenu;
  toggle: (menu: AssistantMenu) => void;
  returnToQuestion: () => void;
  recent: AssistantScope[];
  forget: (all: boolean) => void;
  allowForget: boolean;
  disabled: boolean;
};

export function AssistantControls({ groups, scope, change, menu, toggle, returnToQuestion, recent, forget, allowForget, disabled }: RangeProps) {
  const picker = menu === 'button' || menu === 'question';
  const showRecent = menu === 'recent';
  const selectButton = useRef<HTMLButtonElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const pick = (id: string) => {
    const groupIds = scope.groupIds.includes(id) ? scope.groupIds.filter(s => s !== id) : [...scope.groupIds, id].sort();
    change({ ...scope, groupIds });
    toggle(null);
    returnToQuestion();
  };
  useEffect(() => {
    if (!menu) return;
    if (menu === 'recent') history.current?.focus({ preventScroll: true });
    const outside = (e: Event) => { if (!element.current?.contains(e.target as Node)) toggle(null); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [menu, toggle]);

  return <fieldset className="as-controls" disabled={disabled}>
    <div className="as-targets" ref={element} onKeyDown={e => {
      if (!menu || e.key !== 'Escape' || e.nativeEvent.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      toggle(null);
      if (menu === 'question') returnToQuestion();
      else (showRecent ? historyButton : selectButton).current?.focus();
    }}>
      <button ref={selectButton} className="lib-btn" onClick={() => toggle(picker ? null : 'button')} aria-expanded={picker} aria-label="选择群聊或私聊">
        <AtSign size={16}/> 选会话 <ChevronDown size={13}/>
      </button>
      {scope.groupIds.map(id => {
        const name = groups.find(g => g.id === id)?.name;
        return <button key={id} className="as-tag" title={'移除 ' + name} onClick={() => pick(id)}>
          <span>{name}</span><X size={12}/>
        </button>;
      })}
      <button ref={historyButton} className="lib-btn as-recent" aria-expanded={showRecent} onClick={() => toggle(showRecent ? null : 'recent')}>
        <History size={16}/> 本机记忆
      </button>
      {picker && <ChatPicker groups={groups} ids={scope.groupIds} pick={pick}/>}
      {showRecent && <div className="as-menu as-threads" role="group" aria-label="本机记忆" ref={history} tabIndex={-1}
        onKeyDown={e => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
          if (!rows.length) return;
          const index = rows.findIndex(row => row === document.activeElement);
          const next = e.key === 'ArrowDown' ? index + 1 : index <= 0 ? rows.length - 1 : index - 1;
          rows[next % rows.length]?.focus();
        }}>
        <strong>本机记忆</strong>
        <small>仅保存勾选「记住问答」的内容。每个账号最近 20 个范围，各保留 12 轮。</small>
        {recent.length === 0 && <p>暂无可打开的记忆</p>}
        {recent.map(item => <button key={JSON.stringify(item)} onClick={() => { change(item); toggle(null); returnToQuestion(); }}>
          <span>{scopeNames(item, groups)}<small>{item.from} 至 {item.to}{item.keyword && ' · ' + item.keyword}</small></span>
        </button>)}
        <button disabled={!allowForget} onClick={() => { toggle(null); forget(false); }}><Trash2 size={14}/>清除当前范围</button>
        <button disabled={!allowForget} onClick={() => { toggle(null); forget(true); }}><Trash2 size={14}/>清除本账号全部记忆</button>
      </div>}
    </div>
    <div className="as-period">
      <div className="as-presets">{(['today', '7', '30'] as const).map(period => {
        const range = dates(period);
        return <button key={period} aria-pressed={scope.from === range.from && scope.to === range.to}
          onClick={() => change({ ...scope, ...range })}>{period === 'today' ? '今天' : '近' + period + '天'}</button>;
      })}</div>
      <div className="lb-dates"><DateField label="起始日期" value={scope.from} change={from=>change({...scope,from})}/>
        至 <DateField label="结束日期" value={scope.to} change={to=>change({...scope,to})}/></div>
      <label className="as-keyword"><Search size={14}/><input type="search" aria-label="只看含关键词的原话" maxLength={80}
        placeholder="筛选原话关键词" value={scope.keyword} onChange={e => change({ ...scope, keyword: e.target.value })}/></label>
    </div>
  </fieldset>;
}

function ChatPicker({ groups, ids, pick }: { groups: GroupView[]; ids: string[]; pick: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState('');
  const listId = useId();
  const list = filterChats(groups, 'all', query);
  const enabled = ids.length < 6 ? list : list.filter(g => ids.includes(g.id));
  const active = enabled.find(g => g.id === cursor) ?? enabled[0];
  const activeId = active && listId + '-' + list.indexOf(active);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId, query]);
  return <div className="as-menu">
    <label><Search size={15}/><input autoFocus role="combobox" aria-expanded="true" aria-autocomplete="list"
      aria-controls={listId} aria-activedescendant={activeId} placeholder="搜索群聊或私聊" aria-label="搜索群聊或私聊" value={query}
      onChange={e => { setQuery(e.target.value); setCursor(''); }} onKeyDown={e => {
        if (e.nativeEvent.isComposing || !active) return;
        if (e.key === 'Enter') { e.preventDefault(); pick(active.id); }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setCursor(enabled[(enabled.indexOf(active) + delta + enabled.length) % enabled.length]!.id);
      }}/></label>
    <small role="status">最多选 6 个会话 · 已选 {ids.length} 个</small>
    <div id={listId} role="listbox" aria-label="已授权会话" aria-multiselectable="true">
      {list.map((group, i) => {
        const selected = ids.includes(group.id);
        const Icon = chatKind(group) === 'group' ? UsersRound : UserRound;
        return <button key={group.id} role="option" tabIndex={-1} id={listId + '-' + i} aria-selected={selected}
          data-current={active === group} disabled={!selected && ids.length >= 6}
          onPointerMove={e => { if (!e.currentTarget.disabled && e.pointerType === 'mouse') setCursor(group.id); }}
          onClick={() => pick(group.id)}>
          <Icon size={16}/><span>{group.name}</span>{selected && <Check size={16}/>}
        </button>;
      })}
    </div>
    {!list.length && <p role="status">没有匹配的已勾选会话</p>}
  </div>;
}
