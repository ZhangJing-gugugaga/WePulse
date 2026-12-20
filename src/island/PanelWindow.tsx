import { dismiss } from './dismiss';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CoverageView } from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { useStore } from '../state/store';
import {
  cancelRead,
  closeTodo,
  completeTodo,
  ignoreKind,
  postponeTodo,
  quickAdd,
  resolveOwnership,
  resolveTransfer,
  setPinnedNote,
  startRead,
  undoTodo,
  updateTodo,
} from '../state/queries';
import { useWindowDrag } from './useWindowDrag';
import { useListPosition } from './useListPosition';
import { ONBOARD_ENTRY } from '../lib/labels';
import { useOnboarding } from './useOnboarding';
import { Panel } from './Panel';
import './windowMotion.css';

export function PanelWindow(): React.ReactElement {
  const { state, dispatch, reload, openDetail, closeDetail } = useStore();
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [search, setSearch] = useState<string | null>(null);
  const [localOnly, setLocalOnly] = useState(true);
  const [still, setStill] = useState(false);
  const onboarding = useOnboarding();
  const showOnboardEntry = onboarding.pending && !onboarding.dismissed;
  const deps = useMemo(() => ({ state, dispatch, reload }), [state, dispatch, reload]);
  const contentRef = useRef<HTMLDivElement>(null);
  const { dragging, onDragStart, suppressDragClick } = useWindowDrag('panel', still);
  useListPosition(contentRef, state.bucket + (search?.trim() ? ':filtered' : ''), state.detail.kind === 'closed');

  useEffect(() => {
    const sync = () => void invokeCmd('cfg_get', {}).then(cfg => {
      setLocalOnly(!cfg.account);
      setStill(cfg.display.reduceMotion);
    }).catch(() => {});
    const coverage = () => void invokeCmd('coverage_list', {}).then(setCoverages).catch(() => {});
    const off = listenEvent(EVT.settingsChanged, sync);
    const offCoverage = listenEvent(EVT.coverageChanged, coverage);
    sync();
    coverage();
    return () => { off(); offCoverage(); };
  }, []);

  useEffect(() => {
    if (state.banner?.tone !== 'neutral') return;
    const timer = setTimeout(() => dispatch({ type: 'setBanner', banner: null }), 2200);
    return () => clearTimeout(timer);
  }, [state.banner, dispatch]);

  const collapse = () => void invokeCmd('island_hide', {});
  return (
    <div className={`wp-island wp-island--panel ${dragging ? 'wp-island--dragging' : ''} ${still ? 'wp-island--still' : ''}`}
      style={USE_MOCK ? { width: 'min(380px, 100vw)', height: 'min(480px, 100vh)' } : undefined} onClickCapture={suppressDragClick}>
      <div className="wp-island-inner" ref={contentRef}>
        <Panel
          state={state}
          localOnly={localOnly}
          search={search}
          onSearch={setSearch}
          onRetry={() => void reload()}
          onCollapse={collapse}
          onDragStart={onDragStart}
          coverages={coverages}
          onBucketChange={(bucket) => dispatch({ type: 'setBucket', bucket })}
          onOpenDetail={(id) => void openDetail(id)}
          onDismissBanner={() => dispatch({type:'setBanner', banner:null})}
          onCloseDetail={closeDetail}
          onComplete={(id) => state.bucket === 'archived' ? void undoTodo(deps, id, 'reopen') : void completeTodo(deps, id)}
          onUndo={(id, action) => void undoTodo(deps, id, action)}
          onReopen={(id) => void undoTodo(deps, id, 'reopen')}
          onClose={(id) => void closeTodo(deps, id)}
          onPostpone={(id, preset, until) => void postponeTodo(deps, id, preset, until)}
          onNotMine={(id) => void resolveOwnership(deps, id, false)}
          onIgnoreKind={(id, scope) => void ignoreKind(deps, id, scope)}
          onIsMine={(id) => void resolveOwnership(deps, id, true)}
          onAcceptTransfer={(id) => void resolveTransfer(deps, id, true)}
          onRejectTransfer={(id) => void resolveTransfer(deps, id, false)}
          onPinNote={(id, pinned) => void setPinnedNote(deps, id, pinned)}
          onUpdate={(id, patch) => updateTodo(deps, id, patch)}
          onQuickAdd={title => quickAdd(deps, title)}
          onDraftChange={(value) => dispatch({ type: 'setDraft', draft: value })}
          onReadNow={() => void startRead(deps, 'manual')}
          onCancelRead={(runId) => void cancelRead(deps, runId)}
          onDismissUndo={() => dismiss('.wp-undo', () => dispatch({ type: 'setUndo', undo: null }))}
          onOpenSettings={() => void invokeCmd('settings_open', {}).catch(() => {
            /* 设置窗口打不开时不影响清单 */
          })}
          onboardEntry={
            showOnboardEntry
              ? {
                  dismiss: ONBOARD_ENTRY.panelDismiss,
                  onOpen: onboarding.openSettings,
                  onDismiss: onboarding.dismiss,
                }
              : undefined
          }
        />
        {(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const).map(edge => (
          <div key={edge} aria-hidden="true" className="wp-resize" data-edge={edge} onPointerDown={onDragStart} />
        ))}
      </div>
    </div>
  );
}
