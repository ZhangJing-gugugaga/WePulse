/**
 * 待办与读取相关的操作封装（原子更新 + 失败回滚 + 清晰撤销条）。
 */

import type {
  AppError,
  IslandState,
  IsoLocal,
  ReadTrigger,
  TodoDetail,
  TodoItem,
} from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { FEEDBACK, toAppError } from '../lib/labels';
import { formatDue } from '../lib/format';
import { formatReminderStamp } from '../lib/quickAddParser';
import { getTodoMeta, patchTodoMeta } from '../lib/pmMeta';
import type { Action, AppState, UndoEntry } from './store';

export interface ActionDeps {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  reload: () => Promise<void>;
}

function showError(dispatch: React.Dispatch<Action>, e: unknown): void {
  const err = toAppError(e) as AppError;
  dispatch({ type: 'setLastError', error: err });
  dispatch({
    type: 'setBanner',
    banner: { text: err.userMessage, nextAction: err.nextAction, tone: 'danger' },
  });
}

function flash(dispatch: React.Dispatch<Action>, text: string, extra?: Partial<NonNullable<AppState['banner']>>): void {
  dispatch({ type: 'setBanner', banner: { text, tone: 'neutral', ...extra } });
}

function toItem(detail: TodoDetail): TodoItem {
  const { events: _e, messageChain: _m, canUndo: _u, canReopen: _r, ...rest } = detail;
  return rest;
}

function pushUndo(
  dispatch: React.Dispatch<Action>,
  id: string,
  title: string,
  action: UndoEntry['action'],
  opts?: { transferred?: boolean; label?: string },
): void {
  dispatch({
    type: 'setUndo',
    undo: {
      id,
      title,
      action,
      transferred: opts?.transferred,
      label: opts?.label,
      at: Date.now(),
    },
  });
}

/** 勾选完成 / 确认收齐（原子移除，避免已完成项短暂掉入「其余」再消失） */
export async function completeTodo(deps: ActionDeps, id: string, fromCard = false): Promise<boolean> {
  const { state, dispatch } = deps;
  const before = state.allTodos.find((t) => t.id === id) ?? state.todos.find((t) => t.id === id);
  const mode = before?.status === 'suspectDone' ? 'confirmSuspected' : 'user';
  try {
    const detail = await invokeCmd('todo_complete', { id, mode });
    dispatch({ type: 'removeTodo', id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    const label = before?.bucket === 'followUp' ? '已确认收齐' : '已完成';
    pushUndo(dispatch, id, detail.title, 'undo', { label });
    if (!fromCard) dispatch({ type: 'closeDetail' });
    void deps.reload();
    return true;
  } catch (e) {
    console.error('[wepulse] completeTodo failed:', e instanceof Error ? e.message : String(e), (e as { code?: string })?.code ?? '');
    if (!fromCard) showError(dispatch, e);
    void deps.reload();
    return false;
  }
}

/** 撤销完成 / 重新打开 / 撤销转入跟进 */
export async function undoTodo(deps: ActionDeps, id: string, action: UndoEntry['action']): Promise<void> {
  const { state, dispatch } = deps;
  try {
    let detail: TodoDetail;
    if (action === 'undoTransfer') {
      patchTodoMeta(id, { handoff: undefined, nextCheckAt: undefined });
      detail = await invokeCmd('todo_update', { id, patch: { ownerKind: 'me' } });
    } else if (action === 'undo') {
      detail = await invokeCmd('todo_undo', { id });
    } else {
      patchTodoMeta(id, { handoff: undefined });
      detail = await invokeCmd('todo_reopen', { id });
    }
    if (action !== 'undo') {
      // 非撤销完成类（如撤销转派）即时同步；「撤销完成」不在 reload 前 patchTodo，
      // 避免 reducer 把恢复项先插到列表头部闪现、reload 后再瞬移回真实排序位
      dispatch({ type: 'patchTodo', item: toItem(detail) });
    }
    dispatch({ type: 'popUndo', id });
    if (action !== 'undo' || state.undoStack.length <= 1) flash(dispatch, action === 'reopen' ? FEEDBACK.reopened : FEEDBACK.undone);
    await deps.reload();
    if (action === 'undo') {
      // 确保还原字段同步，但 reload 已把该行放到正确排序位（此处已存在则只原地更新字段，不换位）
      dispatch({ type: 'patchTodo', item: toItem(detail) });
    }
    // 撤销时光倒流：完成飞走的纸卷/玻璃碎片/唱片/手卷/海报从原路飞回复原
    if (action === 'undo' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      try {
        const { playReturnRitual, rememberRitualTitle } = await import('../skins/ritualMotion');
        rememberRitualTitle(id, detail.title);
        requestAnimationFrame(() => {
          void playReturnRitual(id);
        });
      } catch {
        // 非浏览器环境忽略
      }
    }
  } catch (e) {
    console.error('[wepulse] undoTodo failed:', e instanceof Error ? e.message : String(e), (e as { code?: string })?.code ?? '');
    showError(dispatch, e);
  }
}

/** 直接关闭（与完成区分统计） */
export async function closeTodo(deps: ActionDeps, id: string): Promise<void> {
  const { dispatch } = deps;
  try {
    const detail = await invokeCmd('todo_close', { id });
    dispatch({ type: 'removeTodo', id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    pushUndo(dispatch, id, detail.title, 'reopen', { label: '已关闭' });
    dispatch({ type: 'closeDetail' });
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 推迟（只改下次提醒，不改截止时间） */
export async function postponeTodo(
  deps: ActionDeps,
  id: string,
  preset?: '1h' | 'offWork' | 'tomorrowMorning',
  until?: string,
  fromCard = false,
): Promise<boolean> {
  const { dispatch } = deps;
  try {
    const args: { id: string; preset?: '1h' | 'offWork' | 'tomorrowMorning'; until?: string } = { id };
    if (preset) args.preset = preset;
    if (until) args.until = until;
    const detail = await invokeCmd('todo_postpone', args);
    if (detail.postponeUntil) {
      patchTodoMeta(id, { nextCheckAt: detail.postponeUntil });
    }
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (deps.state.detail.kind === 'ready' && deps.state.detail.detail.id === id) {
      dispatch({ type: 'detailReady', detail });
    }
    if (!fromCard) {
      const tip = detail.postponeUntil
        ? `已设提醒：${formatReminderStamp(detail.postponeUntil)}（截止时间不变）`
        : FEEDBACK.postponed;
      flash(dispatch, tip);
    }
    void deps.reload();
    return true;
  } catch (e) {
    if (!fromCard) showError(dispatch, e);
    return false;
  }
}

/** 非我任务 */
export async function setNotMine(deps: ActionDeps, id: string): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('todo_set_not_mine', { id });
    dispatch({ type: 'removeTodo', id });
    dispatch({ type: 'setUndo', undo: null });
    dispatch({ type: 'closeDetail' });
    flash(dispatch, FEEDBACK.ruleCreated);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 忽略此类 */
export async function ignoreKind(
  deps: ActionDeps,
  id: string,
  scope: 'group' | 'account',
): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('todo_ignore_kind', { id, scope });
    dispatch({ type: 'removeTodo', id });
    dispatch({ type: 'closeDetail' });
    flash(dispatch, FEEDBACK.ruleCreated);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/**
 * 转派选择 1：交给接手人，继续在「跟进」追踪。
 * 保留原截止时间与原话，可选设置下次检查时间。
 */
export async function transferToFollowUp(
  deps: ActionDeps,
  id: string,
  assignee: string,
  nextCheckAt?: IsoLocal,
): Promise<TodoDetail | null> {
  const { dispatch, state } = deps;
  const who = assignee.trim() || '对方';
  const before = state.allTodos.find((t) => t.id === id) ?? state.todos.find((t) => t.id === id);
  try {
    patchTodoMeta(id, {
      handoff: { assignee: who, mode: 'followUp', at: new Date().toISOString() },
      originalDueAt: getTodoMeta(id).originalDueAt ?? before?.dueAtLocal,
      ...(nextCheckAt ? { nextCheckAt } : {}),
    });
    let detail = await invokeCmd('todo_update', { id, patch: { ownerKind: 'other' } });
    if (nextCheckAt) {
      detail = await invokeCmd('todo_postpone', { id, until: nextCheckAt }).catch(() => detail);
    }
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (state.detail.kind === 'ready' && state.detail.detail.id === id) {
      dispatch({ type: 'detailReady', detail });
    }
    pushUndo(dispatch, id, detail.title, 'undoTransfer', {
      transferred: true,
      label: `已交给${who}，留在「跟进」`,
    });
    await deps.reload();
    return detail;
  } catch (e) {
    showError(dispatch, e);
    return null;
  }
}

/**
 * 转派选择 3：我不再跟进，退出跟进清单，回看写明谁接手及退出原因。
 */
export async function dropTransfer(
  deps: ActionDeps,
  id: string,
  assignee: string,
  reason?: string,
): Promise<void> {
  const { dispatch } = deps;
  const who = assignee.trim() || '他人';
  const why = reason?.trim() || `已转交${who}，本人不再跟进`;
  try {
    patchTodoMeta(id, {
      handoff: { assignee: who, mode: 'dropped', reason: why, at: new Date().toISOString() },
    });
    const detail = await invokeCmd('todo_accept_transfer', { id });
    dispatch({ type: 'removeTodo', id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    pushUndo(dispatch, id, detail.title, 'reopen', {
      transferred: true,
      label: `已退出跟进（${who}接手）`,
    });
    dispatch({ type: 'closeDetail' });
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 兼容旧调用：accept=true 走退出跟进，accept=false 走「还是我负责」 */
export async function resolveTransfer(
  deps: ActionDeps,
  id: string,
  accept: boolean,
): Promise<void> {
  const { dispatch } = deps;
  if (accept) {
    const meta = getTodoMeta(id);
    await dropTransfer(deps, id, meta.suggestedAssignee ?? '对方');
    return;
  }
  try {
    const detail = await invokeCmd('todo_reject_transfer', { id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (deps.state.detail.kind === 'ready' && deps.state.detail.detail.id === id) {
      dispatch({ type: 'detailReady', detail });
    }
    flash(dispatch, '已确认仍由我负责');
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 待确认 → 是我的 / 非我任务 */
export async function resolveOwnership(
  deps: ActionDeps,
  id: string,
  mine: boolean,
): Promise<void> {
  if (mine) {
    const { dispatch } = deps;
    try {
      const detail = await invokeCmd('todo_update', { id, patch: { ownerKind: 'me' } });
      dispatch({ type: 'patchTodo', item: toItem(detail) });
      await deps.reload();
    } catch (e) {
      showError(dispatch, e);
    }
    return;
  }
  await setNotMine(deps, id);
}

export interface QuickAddOptions {
  dueAtLocal?: IsoLocal;
  dueHasClock?: boolean;
  remindAt?: IsoLocal;
  remindOnly?: boolean;
  remindTarget?: string;
  note?: string;
}

/** 快速新增：支持自然语言解析后的提醒时间 / 截止时间，并当场明确反馈 */
export async function quickAdd(
  deps: ActionDeps,
  title: string,
  options?: QuickAddOptions,
): Promise<boolean> {
  const { dispatch } = deps;
  const trimmed = title.trim();
  if (!trimmed) return false;
  try {
    let detail = await invokeCmd('todo_create_manual', {
      title: trimmed,
      ...(options?.dueAtLocal ? { dueAtLocal: options.dueAtLocal, dueHasClock: options.dueHasClock ?? true } : {}),
      ...(options?.note ? { note: options.note } : {}),
    });
    if (options?.remindAt) {
      patchTodoMeta(detail.id, {
        remindOnly: options.remindOnly ?? !options.dueAtLocal,
        remindTarget: options.remindTarget ?? trimmed,
        nextCheckAt: options.remindAt,
      });
      detail = await invokeCmd('todo_postpone', { id: detail.id, until: options.remindAt }).catch(() => detail);
      flash(dispatch, `已保存，并设好提醒：${formatReminderStamp(options.remindAt)}`, {
        nextAction: options.remindOnly ? '仅提醒你去问/处理，未改交付截止' : undefined,
      });
    } else if (options?.dueAtLocal) {
      flash(dispatch, `已保存，截止时间：${formatDue(options.dueAtLocal, options.dueHasClock ?? true)}`);
    } else {
      flash(dispatch, '已仅记下文字，未设提醒', {
        tone: 'warn',
        actionLabel: '补设提醒',
        actionTodoId: detail.id,
      });
    }
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    dispatch({ type: 'quickSaved', submitted: title, bucket: deps.state.bucket });
    await deps.reload();
    return true;
  } catch (e) {
    showError(dispatch, e);
    return false;
  }
}

/** 更新待办 */
export async function updateTodo(
  deps: ActionDeps,
  id: string,
  patch: {
    title?: string;
    dueAtLocal?: string;
    dueHasClock?: boolean;
    ownerKind?: 'me' | 'other' | 'unknown';
    note?: string;
    pinToTop?: boolean;
  },
): Promise<TodoDetail | null> {
  const { dispatch } = deps;
  try {
    const detail = await invokeCmd('todo_update', { id, patch });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (deps.state.detail.kind === 'ready' && deps.state.detail.detail.id === id) {
      dispatch({ type: 'detailReady', detail });
    }
    await deps.reload();
    return detail;
  } catch (e) {
    showError(dispatch, e);
    return null;
  }
}

/** 钉成便签 / 关闭便签 */
export async function setPinnedNote(deps: ActionDeps, id: string, pinned: boolean): Promise<void> {
  const { dispatch } = deps;
  try {
    const detail = await invokeCmd('todo_set_pinned_note', { id, pinned });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (deps.state.detail.kind === 'ready') dispatch({ type: 'detailReady', detail });
    if (pinned) {
      await invokeCmd('note_open', { todoId: id });
      flash(dispatch, FEEDBACK.noteOpened);
    } else {
      await invokeCmd('note_close', { todoId: id });
      flash(dispatch, FEEDBACK.noteClosed);
    }
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 立即读取 / 回溯补查 */
export async function startRead(
  deps: ActionDeps,
  trigger: ReadTrigger = 'manual',
  opts?: { groupIds?: string[]; from?: IsoLocal; to?: IsoLocal },
): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('read_start', { trigger, ...opts });
    const r = await invokeCmd('read_state', {});
    dispatch({ type: 'setRead', read: r });
  } catch (e) {
    showError(dispatch, e);
  }
}

export async function cancelRead(deps: ActionDeps, runId: string): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('read_cancel', { runId });
    const r = await invokeCmd('read_state', {});
    dispatch({ type: 'setRead', read: r });
    flash(dispatch, FEEDBACK.readCancelled);
  } catch (e) {
    showError(dispatch, e);
  }
}

export async function setPinned(deps: ActionDeps, pinned: boolean): Promise<void> {
  const { dispatch } = deps;
  dispatch({ type: 'setPinned', pinned });
  try {
    await invokeCmd('island_set_pinned', { pinned });
  } catch (e) {
    dispatch({ type: 'setPinned', pinned: !pinned });
    showError(dispatch, e);
  }
}

export async function reportLayout(
  state: IslandState,
  anchor: 'top' | 'left' | 'right' | 'bottom',
  width: number,
  height: number,
  offset?: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, anchor, width, height, offset });
  } catch { /* ignore */ }
}

export async function reportDrag(
  state: IslandState,
  width: number,
  height: number,
  dragX: number,
  dragY: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, width, height, dragX, dragY });
  } catch { /* ignore */ }
}

export async function commitDrag(
  state: IslandState,
  width: number,
  height: number,
  dragX: number,
  dragY: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, width, height, dragX, dragY, commit: true });
  } catch { /* ignore */ }
}
