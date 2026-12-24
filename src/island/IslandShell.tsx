import { dismiss } from './dismiss';
import { requestFocusTodo, requestPanelIntent, type TriageLens } from './focusBridge';
import { useRef, useCallback, useEffect, useState } from 'react';
import { ArrowUpToLine, Pin, PinOff } from 'lucide-react';
import { EVT } from '../ipc/contract';
import { listenEvent } from '../ipc/events';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { derivePriority, useStore } from '../state/store';
import { completeTodo, postponeTodo } from '../state/queries';
import { ISLAND_SIZES } from './statusPriority';
import { useWindowDrag } from './useWindowDrag';
import { dwellTime, HOVER_DELAY_MS } from './dwell';
import { Capsule } from './Capsule';
import { Strip } from './Strip';
import { ToastCard } from './ToastCard';
import './windowMotion.css';

export { HOVER_DELAY_MS, DETACH_HOLD_MS, CAPSULE_LEAVE_DWELL_MS } from './dwell';

export function IslandShell() {
  const { state, dispatch, reload } = useStore();
  const deps = { state, dispatch, reload };
  const mock = USE_MOCK && new URLSearchParams(location.search).get('mock');
  const [detached, setDetached] = useState(mock === 'detached');
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const [localOnly, setLocalOnly] = useState(true);
  const [reduce, setReduce] = useState(false);
  const [systemReduce, setSystemReduce] = useState(matchMedia('(prefers-reduced-motion: reduce)').matches);
  const motionOff = reduce || systemReduce;
  const { top, rest } = derivePriority(
    localOnly && state.view?.conn === 'disconnected'
      ? { ...state, view: { ...state.view, conn: 'ok' } }
      : state,
  );
  const anchor = state.view?.anchor ?? 'top';
  const mode = state.toast ? 'toast' : detached || expanded ? 'capsule' : rest;
  const syncDrop = useCallback(async () => {
    const view = await invokeCmd('island_state', {});
    dispatch({ type: 'setView', view });
    setDetached(!!view.detached);
    if (!view.detached) setPinned(false);
  }, [dispatch]);
  const { dragging, onDragStart, suppressDragClick } = useWindowDrag(mode, motionOff, syncDrop);
  const dock = useCallback(async () => {
    await invokeCmd('island_layout', { state: mode, dock: true, motionOff });
    await syncDrop();
    setExpanded(false);
  }, [mode, motionOff, syncDrop]);
  const dismissToast = useCallback(
    () => dismiss('.wp-toast', () => dispatch({ type: 'setToast', toast: null })),
    [dispatch],
  );
  const open = (todoId?: string, lens?: TriageLens) => {
    setInteracted(true);
    if (todoId) {
      requestFocusTodo(todoId);
    } else if (lens) {
      requestPanelIntent({ lens });
    }
    void invokeCmd('island_show_panel', {});
  };

  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const refresh = () => setSystemReduce(preference.matches);
    preference.addEventListener('change', refresh);
    const sync = () =>
      void invokeCmd('cfg_get', {})
        .then((cfg) => {
          setLocalOnly(!cfg.account);
          setReduce(cfg.display.reduceMotion);
        })
        .catch(() => {});
    sync();
    const off = listenEvent(EVT.settingsChanged, sync);
    void syncDrop().catch(() => {});
    if (mock === 'toast') {
      dispatch({
        type: 'setToast',
        toast: {
          todoId: 't-quote',
          groupName: '项目推进群',
          ownerName: '阿远',
          targetSummary: '定时提醒 · 该你发出新版报价',
          title: '向项目组发送新版报价',
          dueText: new Date(Date.now() + 900000).toISOString(),
        },
      });
    }
    return () => {
      off();
      preference.removeEventListener('change', refresh);
    };
  }, [dispatch, mock, syncDrop]);

  useEffect(() => {
    if (dragging) return;
    void invokeCmd('island_layout', { state: mode, motionOff }).catch(() => {});
  }, [mode, motionOff, dragging]);

  useEffect(() => {
    if (!hovered || mode !== 'strip' || dragging) return;
    const timer = setTimeout(() => setExpanded(true), HOVER_DELAY_MS);
    return () => clearTimeout(timer);
  }, [hovered, dragging, mode]);

  useEffect(() => {
    if (state.view?.paused && state.toast) dispatch({ type: 'clearToasts' });
  }, [state.view?.paused, state.toast, dispatch]);

  const kind = state.toast ? 'toast' : detached ? 'floating' : interacted ? 'preview' : 'brush';
  const duration = dwellTime(kind, false, pinned);
  const paused = hovered || dragging;
  const remaining = useRef(0);
  const autoCollapse = mode === 'capsule' && !detached && rest === 'strip';
  useEffect(() => {
    remaining.current = duration ?? 0;
  }, [duration, mode, state.toast, detached, autoCollapse]);
  useEffect(() => {
    if (paused || duration === null || (!state.toast && !detached && !autoCollapse)) return;
    const start = performance.now();
    const timer = setTimeout(() => {
      if (mode === 'toast') dismissToast();
      else if (detached) void dock().catch(() => void syncDrop());
      else {
        setExpanded(false);
        setInteracted(false);
      }
    }, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [paused, duration, mode, detached, state.toast, autoCollapse, dismissToast, dock, syncDrop]);

  useEffect(() => {
    const card = state.toast;
    if (!card) return;
    let active = true;
    const clear = () => {
      if (active) dispatch({ type: 'clearToasts' });
    };
    const off = listenEvent(EVT.settingsChanged, () => {
      void invokeCmd('cfg_get', {})
        .then((cfg) => {
          if (
            !cfg.reminders.enabled ||
            !cfg.reminders.highUrgencyCard ||
            cfg.display.mode === 'trayOnly' ||
            (card.groupId && !cfg.privacy.wxRiskAccepted)
          ) {
            clear();
          }
        })
        .catch(clear);
    });
    return () => {
      active = false;
      off();
    };
  }, [state.toast, dispatch]);

  const size =
    mode === 'strip' && (anchor === 'left' || anchor === 'right')
      ? { width: 6, height: 120 }
      : ISLAND_SIZES[mode];
  const toastOverdue = !!state.toast?.dueText && Date.parse(state.toast.dueText) < Date.now();
  const dwellTone = state.toast ? (toastOverdue ? 'danger' : 'warn') : top.tone;

  return (
    <div
      className={`wp-island wp-island--${mode} ${motionOff ? 'wp-island--still' : ''} ${dragging ? 'wp-island--dragging' : ''}`}
      style={USE_MOCK ? size : undefined}
      data-state={mode}
      data-detached={detached}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onClickCapture={suppressDragClick}
      onWheel={() => setInteracted(true)}
    >
      <div className="wp-island-inner">
        {mode === 'strip' && (
          <Strip tone={top.tone} anchor={anchor} onClick={() => open()} onDragStart={onDragStart} />
        )}
        {mode === 'capsule' && (
          <Capsule
            top={top}
            preview={state.preview}
            anchor={anchor}
            onInteract={() => setInteracted(true)}
            onClick={open}
            onDragStart={onDragStart}
          />
        )}
        {state.toast && (
          <ToastCard
            key={`toast-${state.toast.todoId}`}
            {...state.toast}
            onOpen={() => open(state.toast?.todoId)}
            onDone={(id) => completeTodo(deps, id, true)}
            onLater={(id) => postponeTodo(deps, id, '1h', undefined, true)}
            onIgnore={dismissToast}
            onDismiss={dismissToast}
          />
        )}
        {detached && mode === 'capsule' && (
          <div className="wp-float-tools">
            <button
              type="button"
              aria-label={pinned ? '取消固定' : '固定悬浮'}
              title={pinned ? '取消固定' : '固定悬浮'}
              aria-pressed={pinned}
              onClick={() => setPinned(!pinned)}
            >
              {pinned ? <PinOff aria-hidden="true" size={14} /> : <Pin aria-hidden="true" size={14} />}
            </button>
            <button type="button" aria-label="立即贴边" title="立即贴边" onClick={() => void dock()}>
              <ArrowUpToLine aria-hidden="true" size={15} />
            </button>
          </div>
        )}
        {(detached || state.toast) && duration && (
          <span
            key={`dwell-${state.toast?.todoId ?? 'float'}`}
            className={`wp-dwell wp-dwell--${dwellTone}`}
            aria-hidden="true"
          >
            <span
              className="wp-dwell-fill"
              style={{ animationPlayState: paused ? 'paused' : 'running', animationDuration: duration + 'ms' }}
            />
          </span>
        )}
      </div>
    </div>
  );
}
