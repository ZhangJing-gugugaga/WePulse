/**
 * 全局状态：Context + useReducer。
 *
 * 只保存「界面需要立即响应」的数据；真实数据以 IPC 返回为准。
 * 事件驱动刷新（`src/state/queries.ts`），不轮询。
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import type {
  AppError,
  Bucket,
  IslandState,
  IslandView,
  ReadStateView,
  TodoDetail,
  TodoItem,
  TopPriority,
} from '../ipc/contract';
import { EVT } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { listenAll, type Unlisten } from '../ipc/events';
import { deriveRestState, pickTopPriority } from '../island/statusPriority';

// ---------------------------------------------------------------------------
// 状态定义
// ---------------------------------------------------------------------------

export type DetailState =
  | { kind: 'closed' }
  | { kind: 'loading'; id: string }
  | { kind: 'ready'; detail: TodoDetail }
  | { kind: 'error'; id: string; error: AppError };

export interface UndoEntry {
  id: string;
  title: string;
  /** 撤销要调用的命令 */
  action: 'undo' | 'reopen';
  transferred?: boolean;
  at: number;
}

export interface EditDraft {
  title: string;
  due: string;
  hasClock: boolean;
  note: string;
  initial: Pick<TodoDetail, 'title' | 'dueAtLocal' | 'dueHasClock' | 'actionText'>;
}

export interface AppState {
  /** 后端给的 IslandView（计数、连接态、优先级） */
  view: IslandView | null;
  todos: TodoItem[];
  preview: TodoItem[];
  listError: AppError | null;
  counts: Record<Bucket, number>;
  overdueCount: number;
  read: ReadStateView | null;
  detail: DetailState;
  /** 当前选中的分组 */
  bucket: Bucket;
  /** 是否显示已完成回看 */
  showDone: boolean;
  /** 撤销条 */
  undo: UndoEntry | null;
  /** 全局错误（一次性提示） */
  banner: { text: string; nextAction?: string; tone: 'neutral' | 'warn' | 'danger' } | null;
  /** 保存在本次运行的内存中，收起或切换详情时保留。 */
  draft: string;
  editDrafts: Record<string, EditDraft>;
  /** 图钉锁定展开 */
  pinned: boolean;
  /** 临时通知卡 */
  toast: { todoId: string; groupId?: string; title: string; dueText?: string } | null;
  toastQueue: NonNullable<AppState['toast']>[];
  /** 首次读取后的旧事项是否已归档过 */
  archiveHintVisible: boolean;
  /** 加载中标记 */
  loading: boolean;
  /** 最近一次错误（供「复制诊断信息」等使用） */
  lastError: AppError | null;
}

const INITIAL: AppState = {
  view: null,
  todos: [],
  preview: [],
  listError: null,
  counts: { mine: 0, followUp: 0, confirm: 0, earlier: 0, archived: 0 },
  overdueCount: 0,
  read: null,
  detail: { kind: 'closed' },
  bucket: 'mine',
  showDone: false,
  undo: null,
  banner: null,
  draft: '',
  editDrafts: {},
  pinned: false,
  toast: null,
  toastQueue: [],
  /** 首次读取后展示「归档今天之前的」提示；用户关闭或归档后置 false */
  archiveHintVisible: true,
  loading: false,
  lastError: null,
};

// ---------------------------------------------------------------------------
// Action
// ---------------------------------------------------------------------------

export type Action =
  | { type: 'setView'; view: IslandView }
  | { type: 'listError'; error: AppError }
  | { type: 'setTodos'; preview: TodoItem[]; items: TodoItem[]; counts: Record<Bucket, number>; overdueCount: number }
  | { type: 'patchTodo'; item: TodoItem }
  | { type: 'setRead'; read: ReadStateView }
  | { type: 'openDetail' }
  | { type: 'detailLoading'; id: string }
  | { type: 'detailReady'; detail: TodoDetail }
  | { type: 'detailError'; id: string; error: AppError }
  | { type: 'closeDetail' }
  | { type: 'setBucket'; bucket: Bucket }
  | { type: 'toggleDone'; show: boolean }
  | { type: 'setUndo'; undo: UndoEntry | null }
  | { type: 'setBanner'; banner: AppState['banner'] }
  | { type: 'setDraft'; draft: string }
  | { type: 'setEditDraft'; id: string; draft: EditDraft | null }
  | { type: 'quickSaved'; submitted: string; bucket: Bucket }
  | { type: 'setPinned'; pinned: boolean }
  | { type: 'clearToasts' }
  | { type: 'setToast'; toast: AppState['toast'] }
  | { type: 'dismissArchiveHint' }
  | { type: 'setLoading'; loading: boolean }
  | { type: 'setLastError'; error: AppError | null };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'setView':
      return { ...state, view: action.view };
    case 'listError':
      return { ...state, loading: false, listError: action.error, todos: [], preview: [] };
    case 'setTodos':
      return {
        ...state,
        todos: action.items,
        preview: action.preview,
        listError: null,
        counts: action.counts,
        overdueCount: action.overdueCount,
        loading: false,
      };
    case 'patchTodo': {
      const exists = state.todos.some((t) => t.id === action.item.id);
      const todos = exists
        ? state.todos.map((t) => (t.id === action.item.id ? action.item : t))
        : [action.item, ...state.todos];
      return { ...state, todos };
    }
    case 'setRead':
      return { ...state, read: action.read };
    case 'openDetail':
      return { ...state, detail: { kind: 'loading', id: '' } };
    case 'detailLoading':
      return { ...state, detail: { kind: 'loading', id: action.id } };
    case 'detailReady':
      if (state.detail.kind === 'closed') return state;
      if ((state.detail.kind === 'ready' ? state.detail.detail.id : state.detail.id) !== action.detail.id) return state;
      return { ...state, detail: { kind: 'ready', detail: action.detail } };
    case 'detailError':
      if (state.detail.kind !== 'loading' || state.detail.id !== action.id) return state;
      return { ...state, detail: { kind: 'error', id: action.id, error: action.error } };
    case 'closeDetail':
      return { ...state, detail: { kind: 'closed' } };
    case 'setBucket':
      if (state.bucket === action.bucket) return state;
      return { ...state, todos: [], loading: true, listError: null, bucket: action.bucket, showDone: action.bucket === 'archived' };
    case 'toggleDone':
      return { ...state, showDone: action.show };
    case 'setUndo':
      return { ...state, undo: action.undo };
    case 'setBanner':
      return { ...state, banner: action.banner };
    case 'setDraft':
      return { ...state, draft: action.draft };
    case 'setEditDraft': {
      const editDrafts = { ...state.editDrafts };
      if (action.draft) editDrafts[action.id] = action.draft;
      else delete editDrafts[action.id];
      return { ...state, editDrafts };
    }
    case 'quickSaved': {
      const returnToMine = state.bucket === action.bucket && state.detail.kind === 'closed';
      return {
        ...state,
        draft: action.submitted === state.draft ? '' : state.draft,
        ...(returnToMine ? { bucket: 'mine' as const, showDone: false } : {}),
      };
    }
    case 'setPinned':
      return { ...state, pinned: action.pinned };
    case 'setToast': {
      if (!action.toast) {
        const [toast = null, ...toastQueue] = state.toastQueue;
        return { ...state, toast, toastQueue };
      }
      if (!state.toast) return { ...state, toast: action.toast };
      if (state.toast.todoId === action.toast.todoId || state.toastQueue.some(t => t.todoId === action.toast?.todoId)) return state;
      return { ...state, toastQueue: [...state.toastQueue, action.toast] };
    }
    case 'clearToasts':
      return { ...state, toast: null, toastQueue: [] };
    case 'dismissArchiveHint':
      return { ...state, archiveHintVisible: false };
    case 'setLoading':
      return { ...state, loading: action.loading };
    case 'setLastError':
      return { ...state, lastError: action.error };
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

export interface StoreValue {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  /** 重新拉取当前分组列表 */
  reload: () => Promise<void>;
  /** 打开某条详情 */
  openDetail: (id: string) => Promise<void>;
  /** 关闭详情回到清单 */
  closeDetail: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

export interface StoreProviderProps {
  children: React.ReactNode;
  /** 首次挂载时是否订阅事件（便签窗口等只读窗口可关闭） */
  subscribe?: boolean;
}

export function StoreProvider({ children, subscribe = true }: StoreProviderProps): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const stateRef = useRef(state);
  stateRef.current = state;

  const request = useRef(0);
  const reload = useCallback(async () => {
    // 设置和便签只读自己的页面数据，避免每开一张便签就复制整份清单。
    if (!subscribe) return;
    const current = stateRef.current;
    const ticket = ++request.current;
    dispatch({ type: 'setLoading', loading: true });
    try {
      const [res, preview] = await Promise.all([
        invokeCmd('todo_list', {
          bucket: current.bucket, includeDone: current.bucket === 'archived', limit: 200,
        }),
        invokeCmd('todo_list', { includeDone: false, limit: 5 }).catch(() => ({items: []})),
      ]);
      while (res.items.length && res.items.length < res.total && ticket === request.current) {
        const more = await invokeCmd('todo_list', {bucket: current.bucket, includeDone: current.bucket === 'archived', limit: 200, offset: res.items.length});
        if (!more.items.length) break;
        res.items.push(...more.items);
      }
      if (ticket !== request.current) return;
      dispatch({
        type: 'setTodos',
        items: res.items,
        preview: preview.items,
        counts: res.counts,
        overdueCount: res.overdueCount,
      });
    } catch (e) {
      if (ticket !== request.current) return;
      // 清单自身提供错误与重试。独立横幅在后续加载成功后仍可能滞留。
      dispatch({ type: 'listError', error: e as AppError });
      dispatch({ type: 'setLastError', error: e as AppError });
    }
  }, [subscribe]);

  const openDetail = useCallback(async (id: string) => {
    dispatch({ type: 'detailLoading', id });
    try {
      const detail = await invokeCmd('todo_get', { id });
      dispatch({ type: 'detailReady', detail });
    } catch (e) {
      dispatch({ type: 'detailError', id, error: e as AppError });
    }
  }, []);

  const closeDetail = useCallback(() => dispatch({ type: 'closeDetail' }), []);

  // 首次拉取
  useEffect(() => {
    void reload();
  }, [reload, state.bucket]);

  // 事件订阅
  useEffect(() => {
    if (!subscribe) return;
    const un: Unlisten = listenAll({
      [EVT.todosChanged]: ({ reason }) => {
        const card = stateRef.current.toast;
        if (stateRef.current.toastQueue.length && (reason === 'scope' || reason === 'groupRemoved')) {
          dispatch({ type: 'clearToasts' });
        } else if (card?.groupId && (reason === 'scope' || reason === 'groupRemoved')) {
          const clear = () => {
            if (stateRef.current.toast === card) dispatch({ type: 'setToast', toast: null });
          };
          void invokeCmd('groups_list', {}).then(groups => {
            if (!groups.some(g => g.id === card.groupId && g.selected && !g.paused &&
              (g.policy === 'all' || g.policy === 'taskOnly'))) clear();
          }).catch(clear);
        }
        void reload();
        const current = stateRef.current.detail;
        if (current.kind === 'ready') {
          void invokeCmd('todo_get', { id: current.detail.id }).then((detail) => {
            const live = stateRef.current.detail;
            if (live.kind === 'ready' && live.detail.id === detail.id) dispatch({ type: 'detailReady', detail });
          }).catch(() => {
            const live = stateRef.current.detail;
            if (live.kind === 'ready' && live.detail.id === current.detail.id) {
              if (!stateRef.current.editDrafts[current.detail.id]) dispatch({ type: 'closeDetail' });
              dispatch({ type: 'setBanner', banner: { text: '待办暂时不可用，请重新打开查看', tone: 'warn' } });
            }
          });
        }
      },
      [EVT.islandView]: (view) => {
        dispatch({ type: 'setView', view });
      },
      [EVT.openTodos]: () => {
        if (document.documentElement.dataset.win === 'panel') void invokeCmd('island_show_panel', {});
      },
      [EVT.selectBucket]: ({ bucket }) => {
        if (document.documentElement.dataset.win === 'panel') dispatch({ type: 'setBucket', bucket });
      },
      [EVT.readProgress]: (progress) => {
        const current = stateRef.current.read;
        if (current?.running && current.runId === progress.runId) {
          dispatch({ type: 'setRead', read: { ...current, ...progress } });
          return;
        }
        void invokeCmd('read_state', {}).then((r) => dispatch({ type: 'setRead', read: r })).catch(() => {
          /* 读取状态拿不到时不影响清单 */
        });
      },
      [EVT.readFinished]: (report) => {
        if (!report.ok) dispatch({type: 'setBanner', banner: {text:report.error?.userMessage ?? '部分群未读取，请检查覆盖时间', tone:'warn'}});

        void invokeCmd('read_state', {}).then((r) => dispatch({ type: 'setRead', read: r })).catch(() => {
          /* 同上 */
        });
      },
      [EVT.toast]: (p) => {
        if (document.documentElement.dataset.win === 'island') dispatch({ type: 'setToast', toast: p });
      },
      [EVT.connChanged]: () => {
        void invokeCmd('island_state', {}).then((v) => dispatch({ type: 'setView', view: v })).catch(() => {
          /* 忽略 */
        });
      },
    });
    return un;
    // 订阅里不再有 openDetail：详情由 IslandShell 直接调用本地 openDetail，不经事件
  }, [subscribe, reload]);

  // 初始视图
  useEffect(() => {
    if (!subscribe) return;
    void invokeCmd('island_state', {})
      .then((v) => dispatch({ type: 'setView', view: v }))
      .catch(() => {
        /* 首次拿不到视图时按本地数据推导 */
      });
    void invokeCmd('read_state', {})
      .then((r) => dispatch({ type: 'setRead', read: r }))
      .catch(() => {
        /* 同上 */
      });
  }, [subscribe]);

  const value = useMemo<StoreValue>(
    () => ({ state, dispatch, reload, openDetail, closeDetail }),
    [state, reload, openDetail, closeDetail],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    throw new Error('useStore 必须在 StoreProvider 内使用');
  }
  return ctx;
}

/**
 * 由「后端视图 + 本地列表」推导胶囊主信息与静息态。
 * 后端视图优先；缺失时用本地数据兜底（保证浏览器内 mock 也能跑）。
 */
export function derivePriority(state: AppState): {
  top: TopPriority;
  rest: IslandState;
} {
  if (state.view) {
    const input = {
      conn: state.view.conn,
      overdueCount: state.view.overdueCount,
      reading: state.view.reading,
      pendingCount: state.view.pendingCount,
      topTitle: undefined,
      paused: state.view.paused,
      modelPending: state.view.modelPending,
    };
    return { top: pickTopPriority(input), rest: deriveRestState(input) };
  }
  const input = {
    conn: 'ok' as const,
    overdueCount: state.overdueCount,
    reading: state.read?.running ?? false,
    pendingCount: state.todos.length,
    topTitle: undefined,
    paused: false,
  };
  return { top: pickTopPriority(input), rest: deriveRestState(input) };
}
