import { motionOff } from '../skins/motion';
import { useAppearance } from '../skins/appearance';
import { dismiss } from './dismiss';
import {
  consumeFocusTodo,
  consumePanelIntent,
  onFocusTodo,
  onPanelIntent,
  requestSettingsGap,
  type TriageLens,
} from './focusBridge';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CoverageView, IsoLocal } from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { useStore } from '../state/store';
import {
  cancelRead,
  closeTodo,
  completeTodo,
  dropTransfer,
  ignoreKind,
  postponeTodo,
  quickAdd,
  resolveOwnership,
  resolveTransfer,
  setPinnedNote,
  startRead,
  transferToFollowUp,
  undoTodo,
  updateTodo,
} from '../state/queries';
import { appendUrgeLog } from '../lib/pmMeta';
import { useWindowDrag } from './useWindowDrag';
import { useListPosition } from './useListPosition';
import { ONBOARD_ENTRY } from '../lib/labels';
import { formatUpdateProgress, updateProgressRatio, useUpdater } from '../lib/useUpdater';
import { useOnboarding } from './useOnboarding';
import { Panel } from './Panel';
import './windowMotion.css';

export function PanelWindow(): React.ReactElement {
  const { state, dispatch, reload, openDetail, closeDetail } = useStore();
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [search, setSearch] = useState<string | null>(null);
  const [lens, setLens] = useState<TriageLens>('all');
  const [localOnly, setLocalOnly] = useState(true);
  const [still, setStill] = useState(false);
  const onboarding = useOnboarding();
  const updater = useUpdater({ autoCheck: true, delayMs: 4500 });
  const showOnboardEntry = onboarding.pending && !onboarding.dismissed;
  const updateNotice =
    !updater.dismissedSession &&
    (updater.phase === 'available' ||
      updater.phase === 'downloading' ||
      updater.phase === 'installing' ||
      (updater.phase === 'error' && Boolean(updater.info?.version))) &&
    updater.info?.version
      ? {
          version: updater.info.version,
          body: updater.info.body,
          phase: updater.phase as 'available' | 'downloading' | 'installing' | 'error',
          progressText: formatUpdateProgress(updater.progress),
          ratio: updateProgressRatio(updater.progress),
          error: updater.error,
          onInstall: () => void updater.install(),
          onDismissOnce: updater.dismissOnce,
          onIgnore: () => void updater.ignoreVersion(),
        }
      : undefined;
  const deps = useMemo(() => ({ state, dispatch, reload }), [state, dispatch, reload]);
  const contentRef = useRef<HTMLDivElement>(null);
  const { dragging, onDragStart, suppressDragClick } = useWindowDrag('panel', still);
  useListPosition(
    contentRef,
    `${state.bucket}:${lens}${search?.trim() ? ':filtered' : ''}`,
    state.detail.kind === 'closed',
  );

  useEffect(() => {
    const sync = () =>
      void invokeCmd('cfg_get', {})
        .then((cfg) => {
          setLocalOnly(!cfg.account);
          setStill(cfg.display.reduceMotion);
        })
        .catch(() => {});
    const coverage = () => void invokeCmd('coverage_list', {}).then(setCoverages).catch(() => {});
    const off = listenEvent(EVT.settingsChanged, sync);
    const offCoverage = listenEvent(EVT.coverageChanged, coverage);
    sync();
    coverage();
    return () => {
      off();
      offCoverage();
    };
  }, []);

  useEffect(() => {
    if (state.banner?.tone !== 'neutral') return;
    const timer = setTimeout(() => dispatch({ type: 'setBanner', banner: null }), 3600);
    return () => clearTimeout(timer);
  }, [state.banner, dispatch]);

  const { skin } = useAppearance();
  const collapsing = useRef(false);
  const wasHidden = useRef(document.hidden);

  useEffect(() => {
    const initialId = (USE_MOCK && new URLSearchParams(window.location.search).get('todoId')) || consumeFocusTodo();
    if (initialId) void openDetail(initialId);
    const initialIntent = consumePanelIntent();
    if (initialIntent?.lens) setLens(initialIntent.lens);
    if (initialIntent?.bucket) dispatch({ type: 'setBucket', bucket: initialIntent.bucket });
    const urlBucket = new URLSearchParams(window.location.search).get('bucket');
    if (urlBucket && ['mine', 'followUp', 'confirm', 'earlier', 'archived'].includes(urlBucket)) {
      dispatch({ type: 'setBucket', bucket: urlBucket as typeof state.bucket });
    }

    const offFocus = onFocusTodo((id) => void openDetail(id));
    const offIntent = onPanelIntent((intent) => {
      if (intent.lens) setLens(intent.lens);
      if (intent.bucket) dispatch({ type: 'setBucket', bucket: intent.bucket });
      if (intent.todoId) void openDetail(intent.todoId);
    });
    return () => {
      offFocus();
      offIntent();
    };
  }, [openDetail, dispatch]);

  useEffect(() => {
    const onVisibility = () => {
      const hidden = document.hidden;
      const returning = wasHidden.current && !hidden;
      wasHidden.current = hidden;
      if (!returning || motionOff()) return;
      const node = contentRef.current;
      if (!node) return;
      const start = {
        glass: 'translateY(-6px) scale(.975)',
        paper: 'perspective(560px) rotateX(-10deg) scale(.985)',
        board: 'perspective(600px) rotateX(10deg) scale(.985)',
        vinyl: 'scale(.965) rotate(-1.5deg)',
        ink: 'scaleX(.95)',
        print: 'translate(5px,-5px) scale(.975)',
      }[skin];
      node.animate(
        [
          { transform: start, opacity: 0.25 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 155, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [skin]);

  const collapse = async () => {
    if (collapsing.current) return;
    collapsing.current = true;
    const node = contentRef.current;
    try {
      if (node && !motionOff()) {
        const end = {
          glass: 'translateY(-14px) scale(.94,.72)',
          paper: 'perspective(560px) rotateX(-68deg)',
          board: 'perspective(600px) rotateX(68deg)',
          vinyl: 'scale(.72) rotate(-8deg)',
          ink: 'scaleX(.14)',
          print: 'translate(10px,-10px) scale(.88)',
        }[skin];
        const fold = node.animate(
          [
            { transform: 'none', opacity: 1 },
            { transform: end, opacity: 0 },
          ],
          { duration: 150, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' },
        );
        try {
          await fold.finished;
          await invokeCmd('island_hide', {});
        } finally {
          fold.cancel();
        }
      } else await invokeCmd('island_hide', {});
    } finally {
      collapsing.current = false;
    }
  };

  const logUrge = async (id: string, note: string, newDueAt?: string, nextCheckAt?: string) => {
    const existing = state.allTodos.find((t) => t.id === id) ?? state.todos.find((t) => t.id === id);
    appendUrgeLog(id, { note, newDueAt, nextCheckAt }, existing?.dueAtLocal);
    if (newDueAt) {
      await updateTodo(deps, id, { dueAtLocal: newDueAt, dueHasClock: true });
    }
    if (nextCheckAt) {
      await postponeTodo(deps, id, undefined, nextCheckAt, false);
    } else {
      dispatch({ type: 'setBanner', banner: { text: '已记下本次催办结果，原约定仍可追溯', tone: 'neutral' } });
    }
  };

  // 待办清单始终是桌面小浮窗（默认 380px 宽）；真机尺寸由宿主窗口决定，纯前端预览用固定舞台模拟小窗比例
  const mockDimensions = USE_MOCK
    ? { width: 'min(380px, 100vw)', height: 'min(540px, 94vh)', flex: 'none' as const }
    : undefined;

  return (
    <div
      className={`wp-island wp-island--panel ${dragging ? 'wp-island--dragging' : ''} ${still ? 'wp-island--still' : ''}`}
      style={mockDimensions}
      onClickCapture={suppressDragClick}
    >
      <div className="wp-island-inner" ref={contentRef}>
        <Panel
          state={state}
          localOnly={localOnly}
          search={search}
          lens={lens}
          onLensChange={setLens}
          onSearch={setSearch}
          onRetry={() => void reload()}
          onCollapse={collapse}
          onDragStart={onDragStart}
          coverages={coverages}
          onBucketChange={(bucket) => {
            setLens('all');
            dispatch({ type: 'setBucket', bucket });
          }}
          onOpenDetail={(id) => void openDetail(id)}
          onDismissBanner={() => dispatch({ type: 'setBanner', banner: null })}
          onCloseDetail={closeDetail}
          onComplete={(id) =>
            state.bucket === 'archived'
              ? void undoTodo(deps, id, 'reopen')
              : void completeTodo(deps, id)
          }
          onUndo={(id, action) => void undoTodo(deps, id, action)}
          onReopen={(id) => void undoTodo(deps, id, 'reopen')}
          onClose={(id) => void closeTodo(deps, id)}
          onPostpone={(id, preset, until) => void postponeTodo(deps, id, preset, until)}
          onNotMine={(id) => void resolveOwnership(deps, id, false)}
          onIgnoreKind={(id, scope) => void ignoreKind(deps, id, scope)}
          onIsMine={(id) => void resolveOwnership(deps, id, true)}
          onTransferToFollowUp={(id, assignee, nextCheckAt) =>
            void transferToFollowUp(deps, id, assignee, nextCheckAt)
          }
          onDropTransfer={(id, assignee, reason) => void dropTransfer(deps, id, assignee, reason)}
          onRejectTransfer={(id) => void resolveTransfer(deps, id, false)}
          onLogUrge={logUrge}
          onPinNote={(id, pinned) => void setPinnedNote(deps, id, pinned)}
          onUpdate={(id, patch) => updateTodo(deps, id, patch)}
          onQuickAdd={(title, options) => quickAdd(deps, title, options)}
          onDraftChange={(value) => dispatch({ type: 'setDraft', draft: value })}
          onReadNow={() => void startRead(deps, 'manual')}
          onBackfillGap={(groupId: string, from: IsoLocal, to: IsoLocal) =>
            void startRead(deps, 'backfill', { groupIds: [groupId], from, to })
          }
          onCancelRead={(runId) => void cancelRead(deps, runId)}
          onToastDone={(id) => completeTodo(deps, id, true)}
          onToastLater={(id) => postponeTodo(deps, id, '1h', undefined, true)}
          onDismissToast={() => dispatch({ type: 'setToast', toast: null })}
          undoStackCount={state.undoStack.length}
          onDismissUndo={() => dismiss('.wp-undo', () => dispatch({ type: 'setUndo', undo: null }))}
          onOpenSettings={(section) =>
            void invokeCmd('settings_open', section ? { section } : {}).catch(() => {})
          }
          onOpenGapInSettings={(groupId, from, to) => {
            requestSettingsGap({ groupId, from, to });
            void invokeCmd('settings_open', { section: 'wechat' }).catch(() => {});
          }}
          onboardEntry={
            showOnboardEntry
              ? {
                  dismiss: ONBOARD_ENTRY.panelDismiss,
                  onOpen: onboarding.openSettings,
                  onDismiss: onboarding.dismiss,
                }
              : undefined
          }
          updateNotice={updateNotice}
        />
        {(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const).map((edge) => (
          <div key={edge} aria-hidden="true" className="wp-resize" data-edge={edge} onPointerDown={onDragStart} />
        ))}
      </div>
    </div>
  );
}
