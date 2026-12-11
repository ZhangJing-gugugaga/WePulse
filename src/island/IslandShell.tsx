/**
 * 四态容器：尺寸上报、状态优先级、贴边、拖动、锁定展开、失焦收起、Esc。
 *
 * 四态：strip（静默细条）→ capsule（轻胶囊）→ panel（展开面板）→ toast（临时通知卡）。
 * 状态切换时通过 `island_layout` 把「态 + anchor + 尺寸」上报给宿主，由宿主改真实窗口尺寸；
 * DOM 侧只做 CSS 过渡（reduced-motion 时直接切换）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Anchor, CoverageView, IslandState } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { useStore, derivePriority } from '../state/store';
import {
  archiveBeforeToday,
  cancelRead,
  closeTodo,
  completeTodo,
  ignoreKind,
  postponeTodo,
  quickAdd,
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
import {
  DRAG_THRESHOLD_PX,
  isDragStarted,
  pickAnchorWithHysteresis,
  pickOffset,
  type ScreenRect,
} from './dragAnchor';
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

/** 拖动会话：拖动中只改这里，**不写 React state**，松手后一次性提交 */
interface DragSession {
  startX: number;
  startY: number;
  started: boolean;
  anchor: Anchor;
  offset: number;
}

/** 读取屏幕可用尺寸（拿不到时退回窗口尺寸，保证不崩） */
function readScreenRect(): ScreenRect {
  if (typeof window === 'undefined') return { width: 1920, height: 1080 };
  const availW = window.screen?.availWidth;
  const availH = window.screen?.availHeight;
  return {
    width: typeof availW === 'number' && availW > 0 ? availW : window.innerWidth,
    height: typeof availH === 'number' && availH > 0 ? availH : window.innerHeight,
  };
}

export function IslandShell(): React.ReactElement {
  const { state, dispatch, reload, openDetail, closeDetail } = useStore();
  const [anchor, setAnchor] = useState<Anchor>('top');
  const [offset, setOffset] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [coverages, setCoverages] = useState<CoverageView[]>([]);
  const [panelHeight, setPanelHeight] = useState(ISLAND_SIZES.panel.height);
  /** 拖动中：给根节点打标记，CSS 关闭过渡避免拖动时尺寸/位置跳变 */
  const [dragging, setDragging] = useState(false);

  const onboarding = useOnboarding();

  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<DragSession | null>(null);
  /** 已提交的 anchor / offset 的镜像，供拖动与上报读取最新值而不必进依赖 */
  const anchorRef = useRef<Anchor>('top');
  const offsetRef = useRef(0);
  anchorRef.current = anchor;
  offsetRef.current = offset;

  const { top, rest } = useMemo(() => derivePriority(state), [state]);

  const deps = useMemo(() => ({ state, dispatch, reload }), [state, dispatch, reload]);

  // ---- 初始配置：anchor / offset / reduceMotion / 覆盖 ----
  useEffect(() => {
    void (async () => {
      try {
        const cfg = await invokeCmd('cfg_get', {});
        setAnchor(cfg.display.anchor);
        setOffset(cfg.display.offset);
        setReduceMotion(cfg.display.reduceMotion);
      } catch {
        /* 取不到配置时用默认值 */
      }
      try {
        const list = await invokeCmd('coverage_list', {});
        setCoverages(list);
      } catch {
        /* 覆盖拿不到时不影响清单 */
      }
    })();
  }, []);

  // ---- 系统「减少动态效果」 ----
  const systemReduceMotion = useMemo(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);
  const motionOff = reduceMotion || systemReduceMotion;

  // ---- 布局上报：态 / anchor / offset 变化时报告尺寸 ----
  // 拖动过程中 anchor/offset 只存在 ref 里，不会触发这里；松手后一次性提交，
  // 因此宿主只收到一次位置变更（后端做平滑移动），前端也不会在拖动中抖动。
  useEffect(() => {
    const size = state.islandState === 'panel'
      ? { width: ISLAND_SIZES.panel.width, height: panelHeight }
      : ISLAND_SIZES[state.islandState];
    void reportLayout(state.islandState, anchor, size.width, size.height, offset);
  }, [state.islandState, anchor, offset, panelHeight]);

  // ---- 面板高度：跟随内容，钳制到屏高 55% ----
  useEffect(() => {
    if (state.islandState !== 'panel') return;
    const el = contentRef.current;
    if (!el) return;
    const screenH = typeof window !== 'undefined' ? window.innerHeight : 900;
    const measured = el.scrollHeight;
    setPanelHeight(clampPanelHeight(measured, screenH));
  }, [state.islandState, state.todos.length, state.detail, state.read, state.banner]);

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
    if (rest === 'strip') {
      leaveTimer.current = setTimeout(() => {
        goState('strip');
      }, LEAVE_DELAY_MS);
    }
  }, [clearTimers, rest, goState]);

  const expand = useCallback(() => {
    clearTimers();
    goState('panel');
    void invokeCmd('island_show_panel', {}).catch(() => {
      /* 宿主侧失败不影响界面 */
    });
  }, [clearTimers, goState]);

  const collapse = useCallback(() => {
    if (state.pinned) return;
    clearTimers();
    // 编辑中保留草稿：草稿在 store 里，收起不清空
    if (state.detail.kind !== 'closed') {
      dispatch({ type: 'closeDetail' });
    }
    goState(rest);
    void invokeCmd('island_hide', {}).catch(() => {
      /* 宿主侧失败不影响界面 */
    });
  }, [state.pinned, state.detail.kind, clearTimers, goState, rest, dispatch]);

  // ---- 失焦 / 点外部 / Esc 收起 ----
  useEffect(() => {
    if (state.islandState !== 'panel') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (state.detail.kind !== 'closed') {
          dispatch({ type: 'closeDetail' });
          return;
        }
        collapse();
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
      if (e.key === 'Enter') {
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

  // ---- 临时通知卡：到达时切到 toast，处理后回到静息态 ----
  useEffect(() => {
    if (state.toast && state.islandState !== 'panel') {
      goState('toast');
    }
  }, [state.toast, state.islandState, goState]);

  const dismissToast = useCallback(() => {
    dispatch({ type: 'setToast', toast: null });
    goState(rest);
  }, [dispatch, goState, rest]);

  // ---- 拖动贴边 ----
  //
  // 三条纪律（对应真机反馈的「抽搐瞬移」）：
  // 1. 用**屏幕坐标**判定贴边，而不是灵动岛自己的窗口坐标（旧实现用 innerWidth/innerHeight，
  //    窗口只有 320×40，稍微一动上下距离就互相反超，anchor 来回横跳）；
  // 2. 换边带迟滞（`SWITCH_MARGIN_PX`），手抖级别的位移不会切 anchor；
  // 3. 拖动中只写 ref、不写 state，松手后**一次性**提交 anchor / offset，
  //    既不反复触发 island_layout，也不会让 DOM 在拖动中抖动。
  const onDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      anchor: anchorRef.current,
      offset: offsetRef.current,
    };
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const d = draggingRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.started) {
        if (!isDragStarted(dx, dy, DRAG_THRESHOLD_PX)) return;
        d.started = true;
        // 只在真正开始拖动时打一次标记（关闭过渡），避免点击时误伤动效
        setDragging(true);
      }

      const screen = readScreenRect();
      const point = { x: e.screenX, y: e.screenY };
      const next = pickAnchorWithHysteresis(point, screen, d.anchor);
      d.anchor = next;
      d.offset = pickOffset(next, point, screen);
    };

    const onUp = (): void => {
      const d = draggingRef.current;
      draggingRef.current = null;
      if (!d?.started) return;
      setDragging(false);

      const anchorChanged = d.anchor !== anchorRef.current;
      const offsetChanged = d.offset !== offsetRef.current;
      if (!anchorChanged && !offsetChanged) return;

      // 一次性提交：React state（驱动一次 island_layout）+ 持久化（cfg_patch）
      setAnchor(d.anchor);
      setOffset(d.offset);
      void invokeCmd('cfg_patch', { patch: { display: { anchor: d.anchor, offset: d.offset } } }).catch(() => {
        /* 记不住位置时下次启动回到默认 */
      });
    };

    const onCancel = (): void => {
      // 指针被系统打断（失焦 / 右键菜单等）：丢弃本次拖动，回到拖动前的位置
      const d = draggingRef.current;
      draggingRef.current = null;
      if (d?.started) setDragging(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  }, []);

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

  const size = state.islandState === 'panel'
    ? { width: ISLAND_SIZES.panel.width, height: panelHeight }
    : ISLAND_SIZES[state.islandState];

  /** 引导未完成且成员没关掉入口时，给一个显眼但可跳过的入口 */
  const showOnboardEntry = onboarding.pending && !onboarding.dismissed;

  return (
    <div
      className={rootClass}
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
            preview={state.todos.slice(0, 5)}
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
            coverages={coverages}
            onPinToggle={() => void setPinned(deps, !state.pinned)}
            onBucketChange={(bucket) => dispatch({ type: 'setBucket', bucket })}
            onOpenDetail={(id) => void openDetail(id)}
            onCloseDetail={closeDetail}
            onComplete={(id) => void completeTodo(deps, id)}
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
