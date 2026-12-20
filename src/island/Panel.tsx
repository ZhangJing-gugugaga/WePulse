/**
 * 常驻清单。标题栏自由拖动，切换应用或点击外部时保留输入与浏览上下文。
 */

import React from 'react';
import { ArticlesView } from '../components/ArticlesView';
import { EVT } from '../ipc/contract';
import { USE_MOCK } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { nextTool, type PanelTool } from './panelTools';
import { Search, Newspaper, Plus, Settings2, X, RefreshCw, AlertCircle } from 'lucide-react';
import type { Bucket, CoverageView, ReadStateView, TodoDetail as TodoDetailDto, TodoItem } from '../ipc/contract';
import { UI } from '../lib/labels';
import type { AppState, UndoEntry } from '../state/store';
import { InitialReview } from '../components/InitialReview';
import { GroupTabs } from '../components/GroupTabs';
import { TodoList } from '../components/TodoList';
import { TodoDetail } from '../components/TodoDetail';
import { QuickAdd } from '../components/QuickAdd';
import { UndoBar } from '../components/UndoBar';
import { EmptyState } from '../components/EmptyState';
import { ReadProgress } from '../components/ReadProgress';
import { ConnLamp, StatusLamp } from '../components/StatusLamp';
import type { PostponePreset } from '../components/PostponeMenu';

export interface PanelProps {
  state: AppState;
  localOnly: boolean;
  search: string | null;
  onSearch: (text: string | null) => void;
  onRetry: () => void;
  onCollapse: () => void;
  onDragStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  coverages: CoverageView[];
  onBucketChange: (bucket: Bucket) => void;
  onOpenDetail: (id: string) => void;
  onDismissBanner: () => void;
  onCloseDetail: () => void;
  onComplete: (id: string) => void;
  onUndo: (id: string, action: UndoEntry['action']) => void;
  onReopen: (id: string) => void;
  onClose: (id: string) => void;
  onPostpone: (id: string, preset?: PostponePreset, until?: string) => void;
  onNotMine: (id: string) => void;
  onIgnoreKind: (id: string, scope: 'group' | 'account') => void;
  onIsMine: (id: string) => void;
  onAcceptTransfer: (id: string) => void;
  onRejectTransfer: (id: string) => void;
  onPinNote: (id: string, pinned: boolean) => void;
  onUpdate: (
    id: string,
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; note?: string; pinToTop?: boolean },
  ) => Promise<TodoDetailDto | null>;
  onQuickAdd: (title: string) => Promise<boolean>;
  onDraftChange: (value: string) => void;
  onReadNow: () => void;
  onCancelRead: (runId: string) => void;
  onDismissUndo: () => void;
  onOpenSettings: () => void;
  /** 引导未完成时的可跳过入口（不传则不展示） */
  onboardEntry?: {
    dismiss: string;
    onOpen: () => void;
    onDismiss: () => void;
  };
}

export function Panel(props: PanelProps): React.ReactElement {
  const { state, search, onSearch } = props;
  const query = search?.trim().normalize('NFKC').toLocaleLowerCase() ?? '';
  const rows = React.useMemo(() => query ? state.todos.filter(todo =>
    [todo.title, todo.groupName, todo.ownerName].some(text =>
      text?.normalize('NFKC').toLocaleLowerCase().includes(query))) : state.todos, [query, state.todos]);
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    setSlow(false);
    if (!state.loading) return;
    const timeout = window.setTimeout(() => setSlow(true), 4000);
    return () => window.clearTimeout(timeout);
  }, [state.loading, state.bucket]);
  const detailOpen = state.detail.kind === 'ready' || state.detail.kind === 'loading' || state.detail.kind === 'error';
  const read: ReadStateView | null = state.read;
  const coverageIssues = props.localOnly ? [] : props.coverages.filter(c => c.lastError || c.gaps.length || !c.coveredTo);
  const [tool, setTool] = React.useState<PanelTool>(() =>
    USE_MOCK && new URLSearchParams(location.search).get('mock') === 'articles' ? 'articles' : null);
  const { onCloseDetail, onCollapse } = props;
  const select = React.useCallback((target: PanelTool, shortcut = false) => {
    const next = nextTool(tool, target, shortcut);
    if (detailOpen) onCloseDetail();
    setTool(next);
    onSearch(next === 'search' ? search ?? '' : null);
    if (shortcut) requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.wp-find input,.wp-quickadd input')?.select());
  }, [tool, detailOpen, onCloseDetail, onSearch, search]);
  const selectRef = React.useRef(select);
  selectRef.current = select;
  React.useEffect(() => listenEvent(EVT.selectView, ({ view }) =>
    selectRef.current(view === 'articles' ? 'articles' : null, true)), []);
  React.useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector('dialog[open]')) return;
      if (e.ctrlKey && ['f', 'n'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        select(e.key.toLowerCase() === 'f' ? 'search' : 'add', true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (detailOpen) onCloseDetail();
        else if (tool) select(null);
        else onCollapse();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [detailOpen, tool, select, onCloseDetail, onCollapse]);

  const problem = !props.localOnly && state.view && state.view.conn !== 'ok' ? state.view : null;
  return (
    <div className="wp-panel" role="dialog" aria-label={`${UI.appName} 待办清单`}>
      <header className="wp-panel-head">
        <div className="wp-title-grip" onPointerDown={props.onDragStart} title="拖动清单">
          <span className="wp-title-label">{tool === 'articles' ? '公众号文章' : '待办'}</span>
          {!problem && (state.view && !props.localOnly ? <ConnLamp conn={state.view.conn} reading={!!read?.running || state.view.reading}
            paused={state.view.paused} modelPending={state.view.modelPending} /> : <span className="wp-conn" data-normal={!read?.running && !state.view?.paused}>
              <StatusLamp tone="neutral" text={read?.running ? '读取中' : state.view?.paused ? '已暂停' : props.localOnly ? '本机' : '连接中'} />
            </span>)}
        </div>
        <div className="wp-panel-head-right">
          <button type="button" className="wp-icon-btn" title="新增待办 (Ctrl+N)" aria-label="新增待办" aria-expanded={tool === 'add'}
            onClick={() => select('add')}><Plus aria-hidden="true" size={18}/></button>
          <button type="button" className="wp-icon-btn" title="筛选待办 (Ctrl+F)" aria-label="筛选待办" aria-expanded={tool === 'search'}
            onClick={() => select('search')}><Search aria-hidden="true" size={16}/></button>
          <button type="button" className="wp-icon-btn" title={tool === 'articles' ? '返回待办' : '公众号文章'} aria-label={tool === 'articles' ? '返回待办' : '公众号文章'}
            aria-expanded={tool === 'articles'} onClick={() => select('articles')}><Newspaper aria-hidden="true" size={16}/></button>
          <button type="button" className="wp-icon-btn" title="立即读取" aria-label="立即读取" disabled={read?.running}
            onClick={props.onReadNow}><RefreshCw aria-hidden="true" className={read?.running ? 'wp-spin' : ''} size={16}/></button>
          <button type="button" className="wp-icon-btn" title={UI.settings} aria-label={UI.settings} onClick={props.onOpenSettings}><Settings2 aria-hidden="true" size={17}/></button>
          <button type="button" className="wp-icon-btn wp-icon-btn--close" title="收起清单" aria-label="收起清单" onClick={onCollapse}><X aria-hidden="true" size={17}/></button>
        </div>
      </header>

      {state.banner ? <div className={`wp-banner wp-banner--${state.banner.tone}`} role="status"
          title={[state.banner.text, state.banner.nextAction].filter(Boolean).join(' ')}><span>{state.banner.text} {state.banner.nextAction}</span>
          <button type="button" className="wp-icon-btn" aria-label="关闭提示" onClick={props.onDismissBanner}>×</button></div> : null}
      <div className="wp-notices">
        {problem && <button type="button" onClick={props.onOpenSettings} className="wp-connection-link">
          <ConnLamp conn={problem.conn} reading={problem.reading} paused={problem.paused} modelPending={problem.modelPending} />
          <span>打开设置</span>
        </button>}
        {read?.running ? <ReadProgress read={read} onCancel={props.onCancelRead}/>
        : !detailOpen && tool !== 'articles' && (props.onboardEntry && !state.todos.length ?
          <div className="wp-onboard-entry">
            <button type="button" onClick={props.onboardEntry.onOpen}>选择群聊或私聊，自动整理待办</button>
            <button type="button" aria-label={props.onboardEntry.dismiss} onClick={props.onboardEntry.onDismiss}><X aria-hidden="true" size={13}/></button>
          </div>
        : coverageIssues.length > 0 && <button type="button" className="wp-coverage-alert" onClick={props.onOpenSettings}>
          <AlertCircle aria-hidden="true" size={14}/>{coverageIssues.length} 个会话尚未查完 · 查看设置
        </button>)}
      </div>

      {/* 主体：详情或清单 */}
      {tool === 'articles' ? <div className="wp-panel-body"><ArticlesView /></div> : detailOpen ? (
        <div className="wp-panel-body">
          {state.detail.kind === 'loading' ? (
            <div className="wp-muted wp-loading">正在打开…</div>
          ) : null}
          {state.detail.kind === 'error' ? (
            <div className="wp-error">
              <div>{state.detail.error.userMessage}</div>
              <div className="wp-error-next">{state.detail.error.nextAction}</div>
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={props.onCloseDetail}>
                {UI.backToList}
              </button>
            </div>
          ) : null}
          {state.detail.kind === 'ready' ? (
            <TodoDetail
              key={state.detail.detail.id}
              detail={state.detail.detail}
              onBack={props.onCloseDetail}
              onComplete={props.onComplete}
              onUndo={(id) => props.onUndo(id, 'undo')}
              onReopen={props.onReopen}
              onClose={props.onClose}
              onPostpone={props.onPostpone}
              onNotMine={props.onNotMine}
              onIgnoreKind={props.onIgnoreKind}
              onPinNote={props.onPinNote}
              onUpdate={props.onUpdate}
            />
          ) : null}
        </div>
      ) : (
        <>
          <GroupTabs active={state.bucket} counts={state.counts} onChange={props.onBucketChange} />
          {tool === 'add' && <QuickAdd draft={state.draft} onDraftChange={props.onDraftChange}
            onSubmit={async title => {
              const saved = await props.onQuickAdd(title);
              if (saved) setTool(current => current === 'add' ? null : current);
              return saved;
            }} />}
          {search != null && <div className="wp-find">
            <Search aria-hidden="true" size={15} />
            <input autoFocus aria-label="筛选当前分组" placeholder="搜索标题、会话或负责人"
              value={search} onChange={e => onSearch(e.currentTarget.value)} maxLength={120} />
            <span role="status">{rows.length} 条</span>
            <button type="button" className="wp-icon-btn" aria-label="关闭筛选" onClick={() => select(null)}><X aria-hidden="true" size={15}/></button>
          </div>}
          <div className="wp-panel-body">
            {state.bucket === 'mine' && !query && <InitialReview />}
            {state.loading && state.todos.length === 0 ? (
              <div className="wp-muted wp-loading" role="status">
                {slow ? <>读取用时较长 <button type="button" className="wp-btn wp-btn--ghost" onClick={props.onRetry}>重新加载</button></> : '正在读取清单…'}
              </div>
            ) : state.listError ? (
              <div className="wp-error" role="alert">
                <p>{state.listError.userMessage || '暂时无法读取清单'}</p>
                <p>{state.listError.nextAction}</p>
                <button type="button" className="wp-btn wp-btn--ghost" onClick={props.onRetry}>重新加载</button>
              </div>
            ) : query && !rows.length ? (
              <div className="wp-loading">当前分组没有匹配项
                <button type="button" className="wp-btn wp-btn--ghost" onClick={() => select(null)}>清除筛选</button>
              </div>
            ) : state.todos.length === 0 ? (
              <EmptyState
                bucket={state.bucket}
                localOnly={props.localOnly}
                view={state.view}
                coverages={props.coverages}
                onReadNow={props.onReadNow}
                onOpenSettings={props.onOpenSettings}
              />
            ) : (
              <TodoList
                key={state.bucket}
                items={rows}
                searching={!!query}
                onPin={props.onPinNote}
                bucket={state.bucket}
                onOpen={props.onOpenDetail}
                onComplete={props.onComplete}
                onPostpone={props.onPostpone}
                onConfirmDone={props.onComplete}
                onStillDoing={(id) => props.onReopen(id)}
                onAcceptTransfer={props.onAcceptTransfer}
                onRejectTransfer={props.onRejectTransfer}
                onIsMine={props.onIsMine}
                onNotMine={props.onNotMine}
              />
            )}
          </div>
        </>
      )}

      <UndoBar undo={state.undo} onUndo={props.onUndo} onDismiss={props.onDismissUndo} />

    </div>
  );
}

/** 供 IslandShell 计算面板内容高度 */
export function panelItemsCount(items: TodoItem[]): number {
  return items.length;
}
