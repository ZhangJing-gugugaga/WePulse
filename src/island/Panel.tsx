/**
 * 展开面板态：顶部分组 + 图钉、中部列表或详情、底部固定「快速新增 + 立即读取」。
 */

import React from 'react';
import type { Bucket, CoverageView, ReadStateView, TodoItem } from '../ipc/contract';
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
  coverages: CoverageView[];
  onPinToggle: () => void;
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
  ) => void;
  onQuickAdd: (title: string) => void;
  onDraftChange: (value: string) => void;
  onReadNow: () => void;
  onCancelRead: (runId: string) => void;
  onArchiveBeforeToday: () => void;
  onDismissArchiveHint: () => void;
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

  return (
    <div className="wp-panel" role="dialog" aria-label={`${UI.appName} 待办清单`}>
      {/* 顶栏 */}
      <header className="wp-panel-head">
        {state.view ? (
          <ConnLamp
            conn={state.view.conn}
            reading={state.view.reading}
            paused={state.view.paused}
            modelPending={state.view.modelPending}
          />
        ) : null}
        <div className="wp-panel-head-right">
          <button
            type="button"
            className={`wp-icon-btn wp-pin ${state.pinned ? 'wp-pin--on' : ''}`}
            aria-pressed={state.pinned}
            aria-label={state.pinned ? UI.unpin : UI.pin}
            title={state.pinned ? UI.unpin : UI.pin}
            onClick={props.onPinToggle}
          >
            📌
          </button>
          <button
            type="button"
            className="wp-icon-btn"
            aria-label={UI.settings}
            title={UI.settings}
            onClick={props.onOpenSettings}
          >
            ⚙
          </button>
        </div>
      </header>

      {/* 首次引导入口：显眼但可跳过 */}
      {props.onboardEntry ? (
        <div className="wp-onboard-entry" role="status">
          <div className="wp-onboard-entry-main">
            <div className="wp-onboard-entry-title">{props.onboardEntry.title}</div>
            {props.onboardEntry.opened ? (
              <div className="wp-onboard-entry-sub">{props.onboardEntry.opened}</div>
            ) : null}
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
            ✕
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
                coverages={props.coverages}
                onReadNow={props.onReadNow}
                onOpenSettings={props.onOpenSettings}
              />
            ) : (
              <TodoList
                items={state.todos}
                bucket={state.bucket}
                showArchiveHint={state.archiveHintVisible}
                onArchiveBeforeToday={props.onArchiveBeforeToday}
                onDismissArchiveHint={props.onDismissArchiveHint}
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
      <footer className="wp-panel-foot">
        <QuickAdd
          draft={state.draft}
          onDraftChange={props.onDraftChange}
          onSubmit={props.onQuickAdd}
          onRequestFocus={props.onRequestFocus}
        />
        <button
          type="button"
          className="wp-btn wp-btn--ghost wp-btn--tiny"
          onClick={props.onReadNow}
          disabled={read?.running === true}
        >
          {read?.running === true ? UI.reading : UI.readNow}
        </button>
      </footer>
    </div>
  );
}

/** 供 IslandShell 计算面板内容高度 */
export function panelItemsCount(items: TodoItem[]): number {
  return items.length;
}
