/**
 * 常驻清单。标题栏自由拖动，切换应用或点击外部时保留输入与浏览上下文。
 */

import React from 'react';
import { Search, Minimize2, MessageSquareText, Settings2, X, RefreshCw, Link2, Check, AlertCircle } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { CommandResult, Bucket, CoverageView, ReadStateView, TodoDetail as TodoDetailDto, TodoItem } from '../ipc/contract';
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
import { ConnLamp } from '../components/StatusLamp';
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
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; pinToTop?: boolean },
  ) => Promise<TodoDetailDto | null>;
  onQuickAdd: (title: string) => Promise<boolean>;
  onDraftChange: (value: string) => void;
  onReadNow: () => void;
  onCancelRead: (runId: string) => void;
  onDismissUndo: () => void;
  onOpenSettings: () => void;
  onRequestFocus: () => void;
  /** 引导未完成时的可跳过入口（不传则不展示） */
  onboardEntry?: {
    title: string;
    action: string;
    dismiss: string;
    /** 刚刚自动打开过设置窗口时的一次性说明 */
    opened?: string;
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
  const [flow, setFlow] = React.useState<CommandResult<'flow_watch'> | null>(null);
  React.useEffect(() => {
    if (!props.localOnly) return;
    let active = true;
    let timer: number;
    const refresh = async () => {
      const result = await invokeCmd('flow_watch', { op: 'status' }).catch(() => null);
      if (!active) return;
      setFlow(result?.alias ? result : null);
      timer = window.setTimeout(refresh, 5000);
    };
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [props.localOnly]);
  const sync = props.localOnly && flow?.alias ? flow : null;
  const syncLabel = sync?.paused ? '同步已暂停' : sync?.problem ? '同步异常'
    : sync?.busy ? '正在查群' : sync?.checked ? '已查 ' + sync.through?.slice(-8, -3) : '等待首查';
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
  const needsSetup = props.localOnly || (state.view && state.view.conn !== 'ok');

  return (
    <div className="wp-panel" role="dialog" aria-label={`${UI.appName} 待办清单`}>
      <header className="wp-panel-head">
        <div className="wp-title-grip" onPointerDown={props.onDragStart} title="拖动清单">
          <span className="wp-ribbon" aria-hidden="true"><Check size={15} strokeWidth={3} /></span>
          <span className="wp-title-label">待办</span>
          {props.localOnly ? <span className="wp-local">{state.view?.paused ? '提醒已暂停' : sync?.copy ? '跟踪副本' : sync ? '单群同步' : '本机清单'}</span> : state.view ? (
            <ConnLamp conn={state.view.conn} reading={state.view.reading}
              paused={state.view.paused} modelPending={state.view.modelPending} />
          ) : null}
        </div>
        <div className="wp-panel-head-right">
          {!detailOpen && <button type="button" className="wp-icon-btn" aria-label="筛选待办"
            title="筛选待办 (Ctrl+F)" aria-expanded={search != null}
            onClick={() => onSearch(search == null ? '' : null)}><Search size={16}/></button>}
          {!detailOpen && <button type="button" className="wp-icon-btn wp-organize"
            title="从群消息整理" aria-label="从群消息整理"
            onClick={() => window.dispatchEvent(new Event('wepulse:paste-chat'))}>
            <MessageSquareText size={17} />{props.localOnly && <span>整理群消息</span>}
          </button>}
          <button type="button" className="wp-icon-btn" aria-label={UI.settings}
            title={UI.settings} onClick={props.onOpenSettings}>
            <Settings2 size={17} />
          </button>
          <button type="button" className="wp-icon-btn" onClick={props.onCollapse} title="收起清单" aria-label="收起清单">
            <Minimize2 size={16} />
          </button>
        </div>
      </header>

      <div className="wp-notices">
        {/* 首次引导入口：显眼但可跳过 */}
        {!sync && props.onboardEntry && !detailOpen && state.bucket === "mine" && !state.todos.length ? (
          <div className="wp-onboard-entry" role="status">
            <div className="wp-onboard-entry-main">
              <div className="wp-onboard-entry-title">从微信群发现待办</div>
              <button
                type="button"
                className="wp-btn wp-btn--primary wp-onboard-entry-btn"
                onClick={props.onboardEntry.onOpen}
              >
                {props.onboardEntry.action}
              </button>
            </div>
            <button
              type="button"
              className="wp-icon-btn wp-icon-btn--tiny"
              onClick={props.onboardEntry.onDismiss}
              aria-label={props.onboardEntry.dismiss}
              title={props.onboardEntry.dismiss}
            >
              <X size={14} />
            </button>
          </div>
        ) : null}

        {/* 一次性提示 */}
        {state.banner ? (
          <div className={`wp-banner wp-banner--${state.banner.tone}`} role="status">
            <span>{state.banner.text}</span>
            {state.banner.nextAction ? <span className="wp-banner-next">{state.banner.nextAction}</span> : null}
          </div>
        ) : null}

        <ReadProgress read={read} onCancel={props.onCancelRead} />

        {coverageIssues.length > 0 && !detailOpen && !read?.running &&
          <button type="button" className="wp-coverage-alert" onClick={props.onOpenSettings}>
            <AlertCircle size={14} />{coverageIssues.length} 个群尚未查完，查看设置
          </button>}
      </div>

      {/* 主体：详情或清单 */}
      {detailOpen ? (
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
          {search != null && <div className="wp-find">
            <Search size={15} />
            <input autoFocus aria-label="筛选当前分组" placeholder="搜索标题、群名或负责人"
              value={search} onChange={e => onSearch(e.currentTarget.value)} maxLength={120} />
            <span role="status">{rows.length} 条</span>
            <button className="wp-icon-btn" aria-label="关闭筛选" onClick={() => onSearch(null)}><X size={15}/></button>
          </div>}
          <div className="wp-panel-body">
            {state.bucket === 'mine' && !query && <InitialReview />}
            {state.loading && state.todos.length === 0 ? (
              <div className="wp-muted wp-loading" role="status">
                {slow ? <>读取用时较长 <button className="wp-btn wp-btn--ghost" onClick={props.onRetry}>重新加载</button></> : '正在读取清单…'}
              </div>
            ) : state.listError ? (
              <div className="wp-error" role="alert">
                <p>{state.listError.userMessage || '暂时无法读取清单'}</p>
                <p>{state.listError.nextAction}</p>
                <button className="wp-btn wp-btn--ghost" onClick={props.onRetry}>重新加载</button>
              </div>
            ) : query && !rows.length ? (
              <div className="wp-loading">当前分组没有匹配项
                <button className="wp-btn wp-btn--ghost" onClick={() => onSearch(null)}>清除筛选</button>
              </div>
            ) : state.todos.length === 0 ? (
              <EmptyState
                bucket={state.bucket}
                localOnly={props.localOnly}
                sync={sync}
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

      {/* 底部固定 */}
      {!detailOpen && <footer className="wp-panel-foot">
        <QuickAdd
          draft={state.draft}
          onDraftChange={props.onDraftChange}
          onSubmit={props.onQuickAdd}
          onRequestFocus={props.onRequestFocus}
        />
        <button
          type="button"
          className="wp-btn wp-btn--ghost wp-btn--tiny"
          title={sync ? (sync.problem || (sync.checked ? '上次查询至 ' + sync.through : syncLabel)) + ' · 查看单群同步设置' : undefined}
          onClick={sync ? () => void invokeCmd('settings_open', {section:'wechat'}).catch(props.onOpenSettings) : needsSetup ? props.onOpenSettings : props.onReadNow}
          disabled={read?.running === true}
        >
          {needsSetup ? <Link2 size={15} /> : <RefreshCw size={14} />}
          {sync ? syncLabel : props.localOnly ? '连接微信' : needsSetup ? '检查设置' : read?.running ? UI.reading : UI.readNow}
        </button>
      </footer>}
    </div>
  );
}

/** 供 IslandShell 计算面板内容高度 */
export function panelItemsCount(items: TodoItem[]): number {
  return items.length;
}
