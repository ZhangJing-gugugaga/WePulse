/**
 * 常驻清单。标题栏自由拖动，切换应用或点击外部时保留输入与浏览上下文。
 */

import React from 'react';
import { Minimize2, MessageSquareText, Settings2, X, RefreshCw, Link2, Check, AlertCircle } from 'lucide-react';
import type { Bucket, CoverageView, ReadStateView, TodoDetail as TodoDetailDto, TodoItem } from '../ipc/contract';
import { UI } from '../lib/labels';
import type { AppState, UndoEntry } from '../state/store';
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
  const { state } = props;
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
          {props.localOnly ? <span className="wp-local">{state.view?.paused ? '提醒已暂停' : '本机清单'}</span> : state.view ? (
            <ConnLamp conn={state.view.conn} reading={state.view.reading}
              paused={state.view.paused} modelPending={state.view.modelPending} />
          ) : null}
        </div>
        <div className="wp-panel-head-right">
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
        {props.onboardEntry && !detailOpen && state.bucket === "mine" && !state.todos.length ? (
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

        {coverageIssues.length > 0 && state.todos.length > 0 && !detailOpen && !read?.running &&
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
          <div className="wp-panel-body">
            {state.loading && state.todos.length === 0 ? (
              <div className="wp-muted wp-loading">正在读取清单…</div>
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
                items={state.todos}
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
          onClick={needsSetup ? props.onOpenSettings : props.onReadNow}
          disabled={read?.running === true}
        >
          {needsSetup ? <Link2 size={15} /> : <RefreshCw size={14} />}
          {props.localOnly ? '连接微信' : needsSetup ? '检查设置' : read?.running ? UI.reading : UI.readNow}
        </button>
      </footer>}
    </div>
  );
}

/** 供 IslandShell 计算面板内容高度 */
export function panelItemsCount(items: TodoItem[]): number {
  return items.length;
}
