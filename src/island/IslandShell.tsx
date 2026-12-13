/** 灵动岛负责短时预览与通知，独立清单长期保留编辑状态，宿主保存两套布局。 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Anchor, CoverageView, IslandLayoutArgs, IslandState } from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { useStore, derivePriority } from '../state/store';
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
import { ISLAND_SIZES } from './statusPriority';
import { DRAG_THRESHOLD_PX, isDragStarted, toDragPoint } from './dragAnchor';
import { useListPosition } from './useListPosition';
import './windowMotion.css';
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
  /** 按下时距左上角或所拖边的距离（CSS 像素） */
  grabX: number;
  grabY: number;
  edge?: IslandLayoutArgs['resizeEdge'];
  pointerId: number;
  state: IslandState;
  width: number;
  height: number;
}

export function IslandShell(): React.ReactElement {
  const { state, dispatch, reload, openDetail, closeDetail } = useStore();
  const [anchor, setAnchor] = useState<Anchor>('top');
  const [offset, setOffset] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [search, setSearch] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [localOnly, setLocalOnly] = useState(true);
  const trayOnlyRef = useRef(false);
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
      const tray = cfg.display.mode === 'trayOnly';
      if (tray && !trayOnlyRef.current) dispatch({ type: 'setIslandState', state: 'strip' });
      trayOnlyRef.current = tray;
    } finally {
      setReady(true);
    }
  }, [dispatch]);

  useEffect(() => {
    const sync = () => void syncAnchorFromBackend().catch(() => {});
    const coverage = () => void invokeCmd('coverage_list', {}).then(setCoverages).catch(() => {});
    const off = listenEvent(EVT.settingsChanged, sync);
    const offCoverage = listenEvent(EVT.coverageChanged, coverage);
    sync();
    coverage();
    return () => { off(); offCoverage(); };
  }, [syncAnchorFromBackend]);

  useEffect(() => {
    if (!state.banner || state.islandState !== 'panel') return;
    const timer = setTimeout(() => dispatch({type: 'setBanner', banner: null}), state.banner.tone === 'neutral' ? 2200 : 6200);
    return () => clearTimeout(timer);
  }, [state.banner, state.islandState, dispatch]);

  // 运行中切换系统“减少动态效果”也要立即生效。
  const [systemReduceMotion, setSystemReduceMotion] = useState(() =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const refresh = () => setSystemReduceMotion(preference.matches);
    preference.addEventListener('change', refresh);
    return () => preference.removeEventListener('change', refresh);
  }, []);
  const motionOff = reduceMotion || systemReduceMotion;
  const size = state.islandState === 'strip' && (anchor === 'left' || anchor === 'right')
    ? { width: 6, height: 120 } : ISLAND_SIZES[state.islandState];

  // 同一 HWND 上只有宿主负责外框。切换期间只显示轮廓，避免文字随尺寸反复换行。
  useLayoutEffect(() => {
    if (!ready) return;
    const previous = islandStateRef.current;
    const next = state.islandState;
    const shell = contentRef.current?.parentElement;
    const morph = previous !== next && !motionOff && !USE_MOCK;
    if (shell) shell.dataset.morph = String(morph);
    sizeRef.current = size;
    islandStateRef.current = next;
    let disposed = false;
    if (previous !== 'panel' && next === 'panel' && !USE_MOCK) {
      void import('@tauri-apps/api/window').then((api) => {
        if (!disposed) return api.getCurrentWindow().setFocus();
      }).catch(() => {});
    }
    const bounds = { state: next, anchor, offset, width: size.width, height: size.height };
    void invokeCmd('island_layout', { ...bounds, motionOff }).catch(async () => {
      // 冷启动时宿主可能尚未就绪。仅对当前窗口状态重试，拖动时让位给手势。
      await new Promise(resolve => window.setTimeout(resolve, 120));
      if (disposed || draggingRef.current) return;
      await invokeCmd('island_layout', { ...bounds, motionOff: true });
    }).catch(() => {
      // 岛的失败提示不能留到下一次成功展开清单时才出现。
      if (!disposed && next === 'panel') {
        dispatch({ type: 'setBanner', banner: { text: '窗口位置未恢复，请从托盘重新打开清单', tone: 'warn' } });
      }
    }).finally(() => {
      if (shell && !disposed) shell.dataset.morph = 'false';
    });
    return () => { disposed = true; };
  }, [ready, state.islandState, anchor, offset, size.width, size.height, motionOff, dispatch]);

  useListPosition(contentRef, state.bucket + (search?.trim() ? ':filtered' : ''), state.islandState === 'panel' && state.detail.kind === 'closed');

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

  const collapse = useCallback(() => {
    clearTimers();
    goState(rest);
  }, [clearTimers, goState, rest]);

  // 对照微信和打开设置均保持清单。托盘唤起与点击一样取消悬停定时器。
  useLayoutEffect(() => {
    clearTimers();
  }, [state.islandState, clearTimers]);
  useEffect(() => {
    if (state.islandState !== 'panel') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.key.toLowerCase() === 'f' && !e.isComposing &&
          state.detail.kind === 'closed' && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        setSearch(previous => previous ?? '');
        contentRef.current?.querySelector<HTMLInputElement>('.wp-find input')?.select();
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing ||
          e.repeat || document.querySelector('dialog[open]')) return;
      if (state.detail.kind !== 'closed') closeDetail();
      else if (search != null) { e.preventDefault(); setSearch(null); }
      else collapse();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.islandState, state.detail.kind, collapse, closeDetail, search]);

  // ---- 键盘：↑↓ 切换预览，Enter 打开（快捷键仅加速） ----
  useEffect(() => {
    if (state.islandState === 'panel') return;
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('dialog[open]')) return;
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
    if (state.islandState === 'strip' && rest === 'capsule' && !dragging) {
      goState('capsule');
    }
  }, [state.islandState, rest, goState, dragging]);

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
    if (!state.toast && state.islandState === 'toast') {
      goState(rest);
    } else if (state.toast && (state.islandState === 'panel' || state.view?.paused)) {
      // 托盘在通知到达时打开清单，避免收起后重放过期卡片。
      dispatch({ type: 'setToast', toast: null });
    } else if (state.toast && state.islandState !== 'toast' && !dragging) {
      goState('toast');
    }
  }, [state.toast, state.islandState, state.view?.paused, goState, rest, dragging, dispatch]);

  useEffect(() => {
    const card = state.toast;
    if (!card) return;
    let active = true;
    const clear = () => { if (active) dispatch({ type: 'setToast', toast: null }); };
    const off = listenEvent(EVT.settingsChanged, () => {
      void invokeCmd('cfg_get', {}).then(cfg => {
        if (!cfg.reminders.enabled || !cfg.reminders.highUrgencyCard || cfg.display.mode === 'trayOnly' ||
          (card.groupId && !cfg.privacy.wxRiskAccepted)) clear();
      }).catch(clear);
    });
    return () => { active = false; off(); };
  }, [state.toast, dispatch]);

  const dismissToast = useCallback(() => {
    dispatch({ type: 'setToast', toast: null });
    goState(rest);
  }, [dispatch, goState, rest]);

  // 拖动过程中最多保留一个在途请求。传抓取点，屏幕光标由宿主读取。
  const suppressClick = useRef(false);
  const onDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button,input,textarea,select,a')) return;
    clearTimers();
    suppressClick.current = false;
    const edge = e.currentTarget.dataset.edge as IslandLayoutArgs['resizeEdge'];
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = {
      startX: e.screenX, startY: e.screenY, started: false,
      grabX: edge?.includes('e') ? window.innerWidth - e.clientX : e.clientX,
      grabY: edge?.includes('s') ? window.innerHeight - e.clientY : e.clientY,
      edge, pointerId: e.pointerId, state: islandStateRef.current,
      width: window.innerWidth, height: window.innerHeight,
    };
  }, [clearTimers]);

  useEffect(() => {
    let pending: Promise<void> | null = null;
    let frame = 0;
    const report = (drag: DragSession, commit: boolean) => {
      const point = toDragPoint(drag.grabX, drag.grabY);
      return invokeCmd('island_layout', {
        state: drag.state, width: drag.width, height: drag.height, ...point, commit,
        resizeEdge: drag.edge, motionOff,
      }).catch(() => {
        if (commit) dispatch({ type: 'setBanner', banner: { text: '位置未保存，请重新调整', tone: 'warn' } });
      });
    };
    const onMove = (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag || drag.pointerId !== e.pointerId || drag.state !== islandStateRef.current) return;
      if (!drag.started) {
        if (!isDragStarted(e.screenX - drag.startX, e.screenY - drag.startY, drag.edge ? 2 : DRAG_THRESHOLD_PX)) return;
        drag.started = true;
        suppressClick.current = true;
        setDragging(true);
      }
      if (pending || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (draggingRef.current !== drag || drag.state !== islandStateRef.current) return;
        pending = report(drag, false).finally(() => { pending = null; });
      });
    };
    const finish = async (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      draggingRef.current = null;
      cancelAnimationFrame(frame);
      frame = 0;
      if (!drag.started) return;
      // 只抑制本次 pointerup 派生的 click，不能吞掉下一个真实按钮点击。
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      await pending;
      try {
        if (draggingRef.current || drag.state !== islandStateRef.current) return;
        if (e.type === 'pointercancel') {
          await invokeCmd('island_layout', { state: drag.state, ...sizeRef.current, motionOff: true }).catch(() => {});
        } else {
          await report(drag, true);
          if (drag.state !== 'panel') await syncAnchorFromBackend().catch(() => {});
        }
      } finally {
        if (!draggingRef.current) setDragging(false);
      }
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
  }, [syncAnchorFromBackend, motionOff, dispatch]);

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
      style={USE_MOCK ? size : { width: '100vw', height: '100vh' }}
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
            preview={state.preview}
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
            search={search}
            onSearch={setSearch}
            onRetry={() => void reload()}
            onCollapse={collapse}
            onDragStart={onDragStart}
            coverages={coverages}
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
            onUpdate={(id, patch) => updateTodo(deps, id, patch)}
            onQuickAdd={async (title) => {
              const saved = await quickAdd(deps, title);
              if (saved) setSearch(null);
              return saved;
            }}
            onDraftChange={(value) => dispatch({ type: 'setDraft', draft: value })}
            onReadNow={() => void startRead(deps, 'manual')}
            onCancelRead={(runId) => void cancelRead(deps, runId)}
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

        {state.islandState === 'panel' && (['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const).map(edge => (
          <div key={edge} aria-hidden="true" className="wp-resize" data-edge={edge} onPointerDown={onDragStart} />
        ))}

        {state.islandState === 'toast' && state.toast ? (
          <ToastCard
            key={state.toast.todoId}
            todoId={state.toast.todoId}
            title={state.toast.title}
            dueText={state.toast.dueText}
            onDone={(id) => completeTodo(deps, id, true)}
            onLater={(id) => postponeTodo(deps, id, '1h', undefined, true)}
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
