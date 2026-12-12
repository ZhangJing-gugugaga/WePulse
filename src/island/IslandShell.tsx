/**
 * 四态容器：尺寸上报、状态优先级、贴边、拖动、锁定展开、失焦收起、Esc。
 *
 * 四态：strip（静默细条）→ capsule（轻胶囊）→ panel（展开面板）→ toast（临时通知卡）。
 * 状态切换时通过 `island_layout` 把「态 + anchor + 尺寸」上报给宿主，由宿主改真实窗口尺寸；
 * DOM 侧只做 CSS 过渡（reduced-motion 时直接切换）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Anchor, CoverageView, IslandState } from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd } from '../ipc/client';
import { useStore, derivePriority } from '../state/store';
import {
  archiveBeforeToday,
  cancelRead,
  closeTodo,
  commitDrag,
  completeTodo,
  ignoreKind,
  postponeTodo,
  quickAdd,
  reportDrag,
  reportLayout,
  resolveOwnership,
  resolveTransfer,
  setPinned,
  setPinnedNote,
  startRead,
  undoTodo,
  updateTodo,
} from '../state/queries';
import { ISLAND_SIZES, clampPanelHeight } from './statusPriority';
import { DRAG_THRESHOLD_PX, isDragStarted, toDragPoint } from './dragAnchor';
import { startOfToday, toIsoLocal } from '../lib/format';
import { ONBOARD_ENTRY } from '../lib/labels';
import { useOnboarding } from './useOnboarding';
import { Strip } from './Strip';
import { Capsule } from './Capsule';
import { Panel } from './Panel';
import { ToastCard } from './ToastCard';

/** 细条悬停展开延时（毫秒），落在 180–250ms 区间 */
export const HOVER_DELAY_MS = 200;
/** 胶囊移开后缩回细条的延时 */
export const LEAVE_DELAY_MS = 260;

/**
 * 拖动会话：拖动中只改这里，**不写 React state**。
 * 锚点 / 偏移由后端权威判定，前端只上报指针在岛窗口内的坐标。
 */
interface DragSession {
  startX: number;
  startY: number;
  started: boolean;
  /** 最后一个指针坐标（岛窗口内 CSS 坐标），松手时连同 commit 一起上报 */
  lastX: number;
  lastY: number;
}

export function IslandShell(): React.ReactElement {
  const { state, dispatch, reload, openDetail, closeDetail } = useStore();
  const [anchor, setAnchor] = useState<Anchor>('top');
  const [offset, setOffset] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [ready, setReady] = useState(false);
  const [localOnly, setLocalOnly] = useState(true);
  const [screenH, setScreenH] = useState(window.screen.availHeight);
  const panelHeight = clampPanelHeight(state.detail.kind === 'closed'
    ? (state.todos.length === 0 ? 286 : Math.min(490, 165 + state.todos.length * 64 + (state.undo ? 36 : 0)))
    : (state.detail.kind === 'ready' && state.detail.detail.origin === 'manual' ? 402 : 488), screenH);
  /** 拖动中：给根节点打标记，CSS 关闭过渡避免拖动时尺寸/位置跳变 */
  const [dragging, setDragging] = useState(false);

  const onboarding = useOnboarding();

  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<DragSession | null>(null);
  /** 当前态的尺寸镜像，拖动上报时要用（不把尺寸放进拖动 effect 的依赖） */
  const sizeRef = useRef<{ width: number; height: number }>(ISLAND_SIZES.strip);
  /** 当前态的镜像，拖动上报时要用 */
  const islandStateRef = useRef<IslandState>('strip');

  const { top, rest } = useMemo(() => derivePriority(localOnly && state.view?.conn === 'disconnected'
    ? { ...state, view: { ...state.view, conn: 'ok' } } : state), [state, localOnly]);

  const deps = useMemo(() => ({ state, dispatch, reload }), [state, dispatch, reload]);

  const syncAnchorFromBackend = useCallback(async () => {
    try {
      const cfg = await invokeCmd('cfg_get', {});
      setAnchor(cfg.display.anchor);
      setOffset(cfg.display.offset);
      setLocalOnly(!cfg.account);
      setReduceMotion(cfg.display.reduceMotion);
      dispatch({ type: 'setPinned', pinned: cfg.display.pinned });
    } finally {
      setReady(true);
    }
  }, [dispatch]);

  useEffect(() => {
    const sync = () => void syncAnchorFromBackend().catch(() => {});
    const coverage = () => void invokeCmd('coverage_list', {}).then(setCoverages).catch(() => {});
    const resize = () => setScreenH(window.screen.availHeight);
    const off = listenEvent(EVT.settingsChanged, sync);
    const offCoverage = listenEvent(EVT.coverageChanged, coverage);
    window.addEventListener('resize', resize);
    sync();
    coverage();
    return () => { off(); offCoverage(); window.removeEventListener('resize', resize); };
  }, [syncAnchorFromBackend]);

  useEffect(() => {
    if (!state.banner || state.islandState !== 'panel') return;
    const timer = setTimeout(() => dispatch({type: 'setBanner', banner: null}), state.banner.tone === 'neutral' ? 2200 : 6200);
    return () => clearTimeout(timer);
  }, [state.banner, state.islandState, dispatch]);

  // ---- 系统「减少动态效果」 ----
  const systemReduceMotion = useMemo(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);
  const motionOff = reduceMotion || systemReduceMotion;

  // 面板高度基于显示器工作区，不能拿上一个窗口（可能只有 6 DIP）当屏幕。
  const size = state.islandState === 'panel'
    ? { width: ISLAND_SIZES.panel.width, height: panelHeight }
    : state.islandState === 'strip' && (anchor === 'left' || anchor === 'right')
      ? { width: 6, height: 120 } : ISLAND_SIZES[state.islandState];
  useEffect(() => {
    if (!ready) return;
    const enteringPanel = islandStateRef.current !== 'panel' && state.islandState === 'panel';
    sizeRef.current = size;
    islandStateRef.current = state.islandState;
    void reportLayout(state.islandState, anchor, size.width, size.height, offset).then(() => {
      if (enteringPanel && islandStateRef.current === 'panel') {
        void import('@tauri-apps/api/window').then((api) => api.getCurrentWindow().setFocus()).catch(() => {});
      }
    });
  }, [ready, state.islandState, anchor, offset, size.width, size.height]);

  // ---- 状态机 ----
  const goState = useCallback(
    (next: IslandState) => {
      dispatch({ type: 'setIslandState', state: next });
    },
    [dispatch],
  );

  const clearTimers = useCallback(() => {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    if (leaveTimer.current) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);
  const handleStripEnter = useCallback(() => {
    clearTimers();
    hoverTimer.current = setTimeout(() => {
      goState('capsule');
    }, HOVER_DELAY_MS);
  }, [clearTimers, goState]);

  const handleCapsuleEnter = useCallback(() => {
    clearTimers();
  }, [clearTimers]);

  const handleCapsuleLeave = useCallback(() => {
    clearTimers();
    // 0 条待办且无异常时，鼠标移开自动缩回细条
    if (rest === 'strip' && !draggingRef.current) {
      leaveTimer.current = setTimeout(() => {
        goState('strip');
      }, LEAVE_DELAY_MS);
    }
  }, [clearTimers, rest, goState]);

  const expand = useCallback(() => {
    clearTimers();
    goState('panel');
  }, [clearTimers, goState]);

  const collapse = useCallback((force = false) => {
    if (state.pinned && !force) return;
    clearTimers();
    // 编辑中保留草稿：草稿在 store 里，收起不清空
    if (state.detail.kind !== 'closed') {
      dispatch({ type: 'closeDetail' });
    }
    goState(rest);
  }, [state.pinned, state.detail.kind, clearTimers, goState, rest, dispatch]);

  useEffect(() => listenEvent(EVT.settingsOpened, () => collapse(true)), [collapse]);

  // ---- 失焦 / 点外部 / Esc 收起 ----
  useEffect(() => {
    if (state.islandState !== 'panel') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        if (state.detail.kind !== 'closed') {
          dispatch({ type: 'closeDetail' });
          return;
        }
        collapse(true);
      }
    };
    const onPointerDown = (e: PointerEvent): void => {
      const el = contentRef.current;
      if (!el) return;
      if (!el.contains(e.target as Node)) {
        collapse();
      }
    };
    const onBlur = (): void => {
      // 锁定展开后失焦不收起
      collapse();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [state.islandState, state.detail.kind, collapse, dispatch]);

  // ---- 键盘：↑↓ 切换预览，Enter 打开（快捷键仅加速） ----
  useEffect(() => {
    if (state.islandState === 'panel') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && !e.defaultPrevented && !e.isComposing && e.target === document.body) {
        e.preventDefault();
        expand();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.islandState, expand]);

  // ---- 静息态同步：有待办或异常时从细条升为胶囊（用户未展开时） ----
  useEffect(() => {
    if (state.islandState === 'strip' && rest === 'capsule') {
      goState('capsule');
    }
  }, [state.islandState, rest, goState]);

  // 便签完成最后一条时，鼠标可能一直在岛外，收不到离开事件。
  useEffect(() => {
    if (state.islandState !== 'capsule' || rest !== 'strip' || dragging) return;
    const timer = setTimeout(() => {
      if (!contentRef.current?.matches(':hover') && !draggingRef.current) goState('strip');
    }, LEAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state.islandState, rest, dragging, goState]);

  // ---- 临时通知卡：到达时切到 toast，处理后回到静息态 ----
  useEffect(() => {
    if (state.toast && state.islandState !== 'panel' && state.islandState !== 'toast') {
      goState('toast');
    }
  }, [state.toast, state.islandState, goState]);

  const dismissToast = useCallback(() => {
    dispatch({ type: 'setToast', toast: null });
    goState(rest);
  }, [dispatch, goState, rest]);

  // 拖动过程中最多保留一个在途请求。传抓取点，屏幕光标由宿主读取。
  const suppressClick = useRef(false);
  const onDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button,input')) return;
    clearTimers();
    suppressClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = {
      startX: e.screenX, startY: e.screenY, started: false,
      lastX: e.clientX, lastY: e.clientY,
    };
  }, [clearTimers]);

  useEffect(() => {
    let pending: Promise<void> | null = null;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      if (!drag.started) {
        if (!isDragStarted(e.screenX - drag.startX, e.screenY - drag.startY, DRAG_THRESHOLD_PX)) return;
        drag.started = true;
        suppressClick.current = true;
        setDragging(true);
      }
      if (pending || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!draggingRef.current) return;
        const { width, height } = sizeRef.current;
        const point = toDragPoint(drag.lastX, drag.lastY);
        pending = reportDrag(islandStateRef.current, width, height, point.dragX, point.dragY)
          .finally(() => { pending = null; });
      });
    };
    const finish = async (e: PointerEvent) => {
      const drag = draggingRef.current;
      draggingRef.current = null;
      cancelAnimationFrame(frame);
      frame = 0;
      if (!drag?.started) return;
      await pending;
      const { width, height } = sizeRef.current;
      if (e.type === 'pointercancel') {
        await reportLayout(islandStateRef.current, anchor, width, height, offset);
      } else {
        await commitDrag(islandStateRef.current, width, height, drag.lastX, drag.lastY);
        await syncAnchorFromBackend().catch(() => {});
      }
      setDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [syncAnchorFromBackend, anchor, offset]);

  // ---- 渲染 ----
  const rootClass = [
    'wp-island',
    `wp-island--${state.islandState}`,
    `wp-island--anchor-${anchor}`,
    motionOff ? 'wp-island--still' : '',
    dragging ? 'wp-island--dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  /** 引导未完成且成员没关掉入口时，给一个显眼但可跳过的入口 */
  const showOnboardEntry = onboarding.pending && !onboarding.dismissed;

  return (
    <div
      className={rootClass}
      onClickCapture={(e) => {
        if (suppressClick.current && e.detail > 0) {
          suppressClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      style={{ width: `${size.width}px`, height: `${size.height}px` }}
      data-state={state.islandState}
      data-anchor={anchor}
      data-dragging={dragging ? 'true' : 'false'}
    >
      <div className="wp-island-inner" ref={contentRef}>
        {state.islandState === 'strip' ? (
          <Strip
            tone={top.tone}
            anchor={anchor}
            onPointerEnter={handleStripEnter}
            onPointerLeave={clearTimers}
            onClick={expand}
            onDragStart={onDragStart}
          />
        ) : null}

        {state.islandState === 'capsule' ? (
          <Capsule
            top={top}
            preview={state.bucket === 'archived' ? [] : state.todos.slice(0, 5)}
            anchor={anchor}
            onClick={expand}
            onPointerEnter={handleCapsuleEnter}
            onPointerLeave={handleCapsuleLeave}
            onDragStart={onDragStart}
            onboardEntry={
              showOnboardEntry
                ? { text: ONBOARD_ENTRY.capsule, onClick: onboarding.openSettings }
                : undefined
            }
          />
        ) : null}

        {state.islandState === 'panel' ? (
          <Panel
            state={state}
            localOnly={localOnly}
            onCollapse={() => collapse(true)}
            onDragStart={onDragStart}
            coverages={coverages}
            onPinToggle={() => void setPinned(deps, !state.pinned)}
            onBucketChange={(bucket) => dispatch({ type: 'setBucket', bucket })}
            onOpenDetail={(id) => void openDetail(id)}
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
            onUpdate={(id, patch) => void updateTodo(deps, id, patch)}
            onQuickAdd={(title) => void quickAdd(deps, title)}
            onDraftChange={(value) => dispatch({ type: 'setDraft', draft: value })}
            onReadNow={() => void startRead(deps, 'manual')}
            onCancelRead={(runId) => void cancelRead(deps, runId)}
            onArchiveBeforeToday={() => void archiveBeforeToday(deps, toIsoLocal(startOfToday()))}
            onDismissArchiveHint={() => dispatch({ type: 'dismissArchiveHint' })}
            onDismissUndo={() => dispatch({ type: 'setUndo', undo: null })}
            onOpenSettings={() => void invokeCmd('settings_open', {}).catch(() => {
              /* 设置窗口打不开时不影响清单 */
            })}
            onboardEntry={
              showOnboardEntry
                ? {
                    title: ONBOARD_ENTRY.panelTitle,
                    action: ONBOARD_ENTRY.panelAction,
                    dismiss: ONBOARD_ENTRY.panelDismiss,
                    opened: onboarding.justOpened ? ONBOARD_ENTRY.opened : undefined,
                    onOpen: onboarding.openSettings,
                    onDismiss: onboarding.dismiss,
                  }
                : undefined
            }
            onRequestFocus={() => {
              void import('@tauri-apps/api/window')
                .then((mod) => mod.getCurrentWindow().setFocus())
                .catch(() => {
                  /* 浏览器/mock 环境无宿主窗口 */
                });
            }}
          />
        ) : null}

        {state.islandState === 'toast' && state.toast ? (
          <ToastCard
            todoId={state.toast.todoId}
            title={state.toast.title}
            dueText={state.toast.dueText}
            onDone={(id) => {
              void completeTodo(deps, id);
              dismissToast();
            }}
            onLater={(id) => {
              void postponeTodo(deps, id, '1h');
              dismissToast();
            }}
            onIgnore={() => {
              dismissToast();
            }}
            onDismiss={dismissToast}
          />
        ) : null}
      </div>
    </div>
  );
}
