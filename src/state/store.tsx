/**
 * 全局状态：Context + useReducer。
 *
 * - 切分组保留旧内容与分组缓存，杜绝 57-115ms「正在读取清单…」闪空与快速反向切换串组。
 * - 同步维护全分组索引 `allTodos`，支持默认全局搜索、全量逾期聚合与项目视图。
 * - 打开详情先拉取就绪再切换，消除「正在打开…」闪屏与短暂空白。
 * - 内置实时提醒滴答，支持短时提醒与跟进检查到点真实弹出提醒卡。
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
import { getPmStore } from '../lib/pmMeta';
import { collectDueReminders } from '../lib/reminderTicker';

export type DetailState =
  | { kind: 'closed' }
  | { kind: 'loading'; id: string }
  | { kind: 'ready'; detail: TodoDetail }
  | { kind: 'error'; id: string; error: AppError };

export interface UndoEntry {
  id: string;
  title: string;
  /** 撤销要调用的命令 */
  action: 'undo' | 'reopen' | 'undoTransfer';
  transferred?: boolean;
  /** 自定义准确反馈前缀（避免“已转派 / 已关闭”冲突） */
  label?: string;
  at: number;
}

export interface EditDraft {
  title: string;
  due: string;
  hasClock: boolean;
  note: string;
  initial: Pick<TodoDetail, 'title' | 'dueAtLocal' | 'dueHasClock' | 'actionText'>;
}

export interface LiveToast {
  todoId: string;
  groupId?: string;
  groupName?: string;
  ownerName?: string;
  targetSummary?: string;
  title: string;
  dueText?: string;
}

export interface AppState {
  view: IslandView | null;
  todos: TodoItem[];
  allTodos: TodoItem[];
  bucketCache: Partial<Record<Bucket, TodoItem[]>>;
  preview: TodoItem[];
  listError: AppError | null;
  counts: Record<Bucket, number>;
  overdueCount: number;
  read: ReadStateView | null;
  detail: DetailState;
  bucket: Bucket;
  showDone: boolean;
  undo: UndoEntry | null;
  undoStack: UndoEntry[];
  banner: {
    text: string;
    nextAction?: string;
    tone: 'neutral' | 'warn' | 'danger';
    actionLabel?: string;
    actionTodoId?: string;
  } | null;
  draft: string;
  editDrafts: Record<string, EditDraft>;
  pinned: boolean;
  toast: LiveToast | null;
  toastQueue: LiveToast[];
  archiveHintVisible: boolean;
  loading: boolean;
  lastError: AppError | null;
}

const INITIAL: AppState = {
  view: null,
  todos: [],
  allTodos: [],
  bucketCache: {},
  preview: [],
  listError: null,
  counts: { mine: 0, followUp: 0, confirm: 0, earlier: 0, archived: 0 },
  overdueCount: 0,
  read: null,
  detail: { kind: 'closed' },
  bucket: 'mine',
  showDone: false,
  undo: null,
  undoStack: [],
  banner: null,
  draft: '',
  editDrafts: {},
  pinned: false,
  toast: null,
  toastQueue: [],
  archiveHintVisible: true,
  loading: false,
  lastError: null,
};

export type Action =
  | { type: 'setView'; view: IslandView }
  | { type: 'listError'; error: AppError }
  | {
      type: 'setTodos';
      bucket: Bucket;
      preview: TodoItem[];
      items: TodoItem[];
      allItems?: TodoItem[];
      counts: Record<Bucket, number>;
      overdueCount: number;
    }
  | { type: 'patchTodo'; item: TodoItem }
  | { type: 'removeTodo'; id: string }
  | { type: 'setRead'; read: ReadStateView }
  | { type: 'openDetail' }
  | { type: 'detailLoading'; id: string }
  | { type: 'detailReady'; detail: TodoDetail }
  | { type: 'detailError'; id: string; error: AppError }
  | { type: 'closeDetail' }
  | { type: 'setBucket'; bucket: Bucket }
  | { type: 'toggleDone'; show: boolean }
  | { type: 'setUndo'; undo: UndoEntry | null }
  | { type: 'popUndo'; id?: string }
  | { type: 'setBanner'; banner: AppState['banner'] }
  | { type: 'setDraft'; draft: string }
  | { type: 'setEditDraft'; id: string; draft: EditDraft | null }
  | { type: 'quickSaved'; submitted: string; bucket: Bucket }
  | { type: 'setPinned'; pinned: boolean }
  | { type: 'clearToasts' }
  | { type: 'setToast'; toast: LiveToast | null }
  | { type: 'dismissArchiveHint' }
  | { type: 'setLoading'; loading: boolean }
  | { type: 'setLastError'; error: AppError | null };

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'setView':
      return { ...state, view: action.view };
    case 'listError':
      return { ...state, loading: false, listError: action.error };
    case 'setTodos': {
      // 串组防护：只接受当前选中分组的结果，历史慢响应直接丢弃
      if (action.bucket !== state.bucket) {
        return {
          ...state,
          bucketCache: { ...state.bucketCache, [action.bucket]: action.items },
          ...(action.allItems ? { allTodos: action.allItems } : {}),
        };
      }
      const nextCache: Partial<Record<Bucket, TodoItem[]>> = {
        ...state.bucketCache,
        [action.bucket]: action.items,
      };
      if (action.allItems) {
        const grouped: Record<Bucket, TodoItem[]> = {
          mine: [],
          followUp: [],
          confirm: [],
          earlier: [],
          archived: [],
        };
        for (const item of action.allItems) {
          grouped[item.bucket]?.push(item);
        }
        nextCache.mine = grouped.mine;
        nextCache.followUp = grouped.followUp;
        nextCache.confirm = grouped.confirm;
        nextCache.earlier = grouped.earlier;
        nextCache.archived = grouped.archived;
      }
      return {
        ...state,
        todos: action.items,
        allTodos: action.allItems ?? state.allTodos,
        bucketCache: nextCache,
        preview: action.preview,
        listError: null,
        counts: action.counts,
        overdueCount: action.overdueCount,
        loading: false,
      };
    }
    case 'patchTodo': {
      const activeBucket = state.bucket !== 'archived';
      const itemInactive = ['done', 'closed', 'archived', 'rejected'].includes(action.item.status);
      let todos = state.todos;
      if (activeBucket && (itemInactive || action.item.bucket !== state.bucket)) {
        // 避免已完成/已转出事项短暂跳到「其余」分组再消失
        todos = state.todos.filter((t) => t.id !== action.item.id);
      } else {
        const exists = state.todos.some((t) => t.id === action.item.id);
        if (exists) {
          todos = state.todos.map((t) => (t.id === action.item.id ? action.item : t));
        } else if (action.item.bucket === state.bucket) {
          // 按 allTodos 相对顺序插入对应位置，绝不盲目 prepend 到下标 0 造成「先跳顶部再跳回原位」
          const relIdx = state.allTodos.findIndex((t) => t.id === action.item.id);
          let insertAt = state.todos.length;
          if (relIdx >= 0) {
            const beforeIds = new Set(state.allTodos.slice(0, relIdx).map((t) => t.id));
            insertAt = state.todos.filter((t) => beforeIds.has(t.id)).length;
          }
          todos = [...state.todos.slice(0, insertAt), action.item, ...state.todos.slice(insertAt)];
        }
      }
      const allExists = state.allTodos.some((t) => t.id === action.item.id);
      const allTodos = allExists
        ? state.allTodos.map((t) => (t.id === action.item.id ? action.item : t))
        : [action.item, ...state.allTodos];
      return {
        ...state,
        todos,
        allTodos,
        bucketCache: { ...state.bucketCache, [state.bucket]: todos },
      };
    }
    case 'removeTodo': {
      const todos = state.todos.filter((t) => t.id !== action.id);
      return {
        ...state,
        todos,
        bucketCache: { ...state.bucketCache, [state.bucket]: todos },
      };
    }
    case 'setRead':
      return { ...state, read: action.read };
    case 'openDetail':
      return { ...state, detail: { kind: 'loading', id: '' } };
    case 'detailLoading':
      return { ...state, detail: { kind: 'loading', id: action.id } };
    case 'detailReady':
      return { ...state, detail: { kind: 'ready', detail: action.detail } };
    case 'detailError':
      return { ...state, detail: { kind: 'error', id: action.id, error: action.error } };
    case 'closeDetail':
      return { ...state, detail: { kind: 'closed' } };
    case 'setBucket': {
      if (state.bucket === action.bucket) return state;
      const cached = state.bucketCache[action.bucket];
      // 保留缓存或当前画面直到新数据就绪，彻底消除切换分组闪空
      return {
        ...state,
        todos: cached ?? state.todos,
        loading: !cached,
        listError: null,
        bucket: action.bucket,
        showDone: action.bucket === 'archived',
      };
    }
    case 'toggleDone':
      return { ...state, showDone: action.show };
    case 'setUndo': {
      if (!action.undo) return { ...state, undo: null, undoStack: [] };
      const stack = [action.undo, ...state.undoStack.filter((item) => item.id !== action.undo!.id)].slice(0, 3);
      return { ...state, undo: stack[0] ?? null, undoStack: stack };
    }
    case 'popUndo': {
      const stack = action.id
        ? state.undoStack.filter((item) => item.id !== action.id)
        : state.undoStack.slice(1);
      return { ...state, undo: stack[0] ?? null, undoStack: stack };
    }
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
      if (state.toast.todoId === action.toast.todoId || state.toastQueue.some((t) => t.todoId === action.toast?.todoId)) {
        return state;
      }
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

export interface StoreValue {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  reload: () => Promise<void>;
  openDetail: (id: string) => Promise<void>;
  closeDetail: () => void;
}

const StoreContext = createContext<StoreValue | null>(null);

export interface StoreProviderProps {
  children: React.ReactNode;
  subscribe?: boolean;
  islandViewRef?: React.Ref<(view: IslandView) => void>;
}

export function StoreProvider({ children, subscribe = true, islandViewRef }: StoreProviderProps): React.ReactElement {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  React.useImperativeHandle(islandViewRef, () => (view: IslandView) => dispatch({ type: 'setView', view }), []);
  const stateRef = useRef(state);
  stateRef.current = state;

  const request = useRef(0);
  const detailReq = useRef(0);
  const firedReminders = useRef<Set<string>>(new Set());
  const remindersEnabledRef = useRef(true);

  const reload = useCallback(async () => {
    if (!subscribe) return;
    const targetBucket = stateRef.current.bucket;
    const ticket = ++request.current;
    if (!stateRef.current.bucketCache[targetBucket]) {
      dispatch({ type: 'setLoading', loading: true });
    }
    try {
      const [res, allRes, preview] = await Promise.all([
        invokeCmd('todo_list', {
          bucket: targetBucket,
          includeDone: targetBucket === 'archived',
          limit: 200,
        }),
        invokeCmd('todo_list', {
          includeDone: true,
          limit: 500,
        }).catch(() => null),
        invokeCmd('todo_list', { includeDone: false, limit: 5 }).catch(() => ({ items: [] })),
      ]);
      while (res.items.length && res.items.length < res.total && ticket === request.current) {
        const more = await invokeCmd('todo_list', {
          bucket: targetBucket,
          includeDone: targetBucket === 'archived',
          limit: 200,
          offset: res.items.length,
        });
        if (!more.items.length) break;
        res.items.push(...more.items);
      }
      if (ticket !== request.current || targetBucket !== stateRef.current.bucket) return;
      dispatch({
        type: 'setTodos',
        bucket: targetBucket,
        items: res.items,
        allItems: allRes?.items,
        preview: preview.items,
        counts: res.counts,
        overdueCount: res.overdueCount,
      });
    } catch (e) {
      if (ticket !== request.current || targetBucket !== stateRef.current.bucket) return;
      dispatch({ type: 'listError', error: e as AppError });
      dispatch({ type: 'setLastError', error: e as AppError });
    }
  }, [subscribe]);

  const openDetail = useCallback(async (id: string) => {
    const ticket = ++detailReq.current;
    // 短等待不闪「正在打开…」，超过 180ms 才显示加载态
    const slowTimer = window.setTimeout(() => {
      if (detailReq.current === ticket) {
        dispatch({ type: 'detailLoading', id });
      }
    }, 180);
    try {
      const detail = await invokeCmd('todo_get', { id });
      window.clearTimeout(slowTimer);
      if (detailReq.current !== ticket) return;
      dispatch({ type: 'detailReady', detail });
    } catch (e) {
      window.clearTimeout(slowTimer);
      if (detailReq.current !== ticket) return;
      dispatch({ type: 'detailError', id, error: e as AppError });
    }
  }, []);

  const closeDetail = useCallback(() => {
    detailReq.current += 1;
    dispatch({ type: 'closeDetail' });
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, state.bucket]);

  // 实时提醒检查（每 1 秒检查一次短时提醒与跟进检查提醒）
  useEffect(() => {
    if (!subscribe) return;
    const syncCfg = () => {
      void invokeCmd('cfg_get', {})
        .then((cfg) => {
          remindersEnabledRef.current = cfg.reminders.enabled;
        })
        .catch(() => {});
    };
    syncCfg();
    const offCfg = listenAll({ [EVT.settingsChanged]: syncCfg });
    const interval = window.setInterval(() => {
      const cur = stateRef.current;
      if (cur.view?.paused) return;
      const pool = cur.allTodos.length ? cur.allTodos : cur.todos;
      const hits = collectDueReminders(
        pool,
        getPmStore(),
        Date.now(),
        firedReminders.current,
        remindersEnabledRef.current,
      );
      for (const hit of hits) {
        firedReminders.current.add(hit.key);
        dispatch({
          type: 'setToast',
          toast: {
            todoId: hit.todoId,
            groupId: hit.groupId,
            groupName: hit.groupName,
            ownerName: hit.ownerName,
            targetSummary: hit.targetSummary,
            title: hit.title,
            dueText: hit.dueText,
          },
        });
      }
    }, 1000);
    return () => {
      offCfg();
      window.clearInterval(interval);
    };
  }, [subscribe]);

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
          void invokeCmd('groups_list', {})
            .then((groups) => {
              if (!groups.some((g) => g.id === card.groupId && g.selected && !g.paused && (g.policy === 'all' || g.policy === 'taskOnly'))) {
                clear();
              }
            })
            .catch(clear);
        }
        void reload();
        const current = stateRef.current.detail;
        if (current.kind === 'ready') {
          void invokeCmd('todo_get', { id: current.detail.id })
            .then((detail) => {
              const live = stateRef.current.detail;
              if (live.kind === 'ready' && live.detail.id === detail.id) dispatch({ type: 'detailReady', detail });
            })
            .catch(() => {
              const live = stateRef.current.detail;
              if (live.kind === 'ready' && live.detail.id === current.detail.id) {
                if (!stateRef.current.editDrafts[current.detail.id]) dispatch({ type: 'closeDetail' });
                dispatch({ type: 'setBanner', banner: { text: '待办暂时不可用，请重新打开查看', tone: 'warn' } });
              }
            });
        }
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
        void invokeCmd('read_state', {}).then((r) => dispatch({ type: 'setRead', read: r })).catch(() => {});
      },
      [EVT.readFinished]: (report) => {
        if (!report.ok) {
          dispatch({
            type: 'setBanner',
            banner: { text: report.error?.userMessage ?? '部分群未读取，请检查覆盖时间', tone: 'warn' },
          });
        }
        void invokeCmd('read_state', {}).then((r) => dispatch({ type: 'setRead', read: r })).catch(() => {});
      },
      [EVT.toast]: (p) => {
        if (document.documentElement.dataset.win === 'island' || document.documentElement.dataset.win === 'panel') {
          dispatch({ type: 'setToast', toast: p });
        }
      },
      [EVT.connChanged]: () => {
        void invokeCmd('island_state', {}).then((v) => dispatch({ type: 'setView', view: v })).catch(() => {});
      },
    });
    return un;
  }, [subscribe, reload]);

  useEffect(() => {
    if (!subscribe) return;
    void invokeCmd('island_state', {}).then((v) => dispatch({ type: 'setView', view: v })).catch(() => {});
    void invokeCmd('read_state', {}).then((r) => dispatch({ type: 'setRead', read: r })).catch(() => {});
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
