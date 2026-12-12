/**
 * 待办与读取相关的操作封装（乐观更新 + 失败回滚 + 撤销条）。
 *
 * 组件层只调用这里的方法，不直接拼命令参数。
 */

import type {
  AppError,
  IslandState,
  ReadTrigger,
  TodoDetail,
  TodoItem,
} from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { toAppError } from '../lib/labels';
import { FEEDBACK } from '../lib/labels';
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

function flash(dispatch: React.Dispatch<Action>, text: string): void {
  dispatch({ type: 'setBanner', banner: { text, tone: 'neutral' } });
}

/** 把详情转成列表项（用于乐观更新） */
function toItem(detail: TodoDetail): TodoItem {
  const { events: _e, messageChain: _m, canUndo: _u, canReopen: _r, ...rest } = detail;
  return rest;
}

function pushUndo(dispatch: React.Dispatch<Action>, id: string, title: string, action: UndoEntry['action']): void {
  dispatch({ type: 'setUndo', undo: { id, title, action, at: Date.now() } });
}

/** 勾选完成（乐观更新 + 撤销条） */
export async function completeTodo(deps: ActionDeps, id: string): Promise<void> {
  const { state, dispatch } = deps;
  const before = state.todos.find((t) => t.id === id);
  const mode = before?.status === 'suspectDone' ? 'confirmSuspected' : 'user';
  try {
    const detail = await invokeCmd('todo_complete', { id, mode });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    pushUndo(dispatch, id, detail.title, 'undo');
    dispatch({ type: 'closeDetail' });
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
    await deps.reload();
  }
}

/** 撤销完成 / 重新打开 */
export async function undoTodo(deps: ActionDeps, id: string, action: UndoEntry['action']): Promise<void> {
  const { dispatch } = deps;
  try {
    const detail =
      action === 'undo'
        ? await invokeCmd('todo_undo', { id })
        : await invokeCmd('todo_reopen', { id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    dispatch({ type: 'setUndo', undo: null });
    flash(dispatch, action === 'undo' ? FEEDBACK.undone : FEEDBACK.reopened);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 直接关闭（与完成区分统计） */
export async function closeTodo(deps: ActionDeps, id: string): Promise<void> {
  const { dispatch } = deps;
  try {
    const detail = await invokeCmd('todo_close', { id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    pushUndo(dispatch, id, detail.title, 'reopen');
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
): Promise<void> {
  const { dispatch } = deps;
  try {
    const args: { id: string; preset?: '1h' | 'offWork' | 'tomorrowMorning'; until?: string } = { id };
    if (preset) args.preset = preset;
    if (until) args.until = until;
    const detail = await invokeCmd('todo_postpone', args);
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    flash(dispatch, FEEDBACK.postponed);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 非我任务 */
export async function setNotMine(deps: ActionDeps, id: string): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('todo_set_not_mine', { id });
    dispatch({ type: 'setUndo', undo: null });
    dispatch({ type: 'closeDetail' });
    flash(dispatch, FEEDBACK.ruleCreated);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 忽略此类（先在界面确认影响范围，再执行） */
export async function ignoreKind(
  deps: ActionDeps,
  id: string,
  scope: 'group' | 'account',
): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('todo_ignore_kind', { id, scope });
    dispatch({ type: 'closeDetail' });
    flash(dispatch, FEEDBACK.ruleCreated);
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 确认疑似转派 → 移出；否认 → 留在清单 */
export async function resolveTransfer(
  deps: ActionDeps,
  id: string,
  accept: boolean,
): Promise<void> {
  const { dispatch } = deps;
  try {
    const detail = accept
      ? await invokeCmd('todo_accept_transfer', { id })
      : await invokeCmd('todo_reject_transfer', { id });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    if (accept) {
      pushUndo(dispatch, id, detail.title, 'reopen');
    }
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

/** 快速新增 */
export async function quickAdd(deps: ActionDeps, title: string): Promise<boolean> {
  const { dispatch } = deps;
  const trimmed = title.trim();
  if (!trimmed) return false;
  try {
    const detail = await invokeCmd('todo_create_manual', { title: trimmed });
    dispatch({ type: 'patchTodo', item: toItem(detail) });
    dispatch({ type: 'setDraft', draft: '' });
    dispatch({ type: 'setBucket', bucket: 'mine' });
    dispatch({ type: 'closeDetail' });
    await deps.reload();
    return true;
  } catch (e) {
    showError(dispatch, e);
    return false;
  }
}

/** 更新待办（标题 / 时间 / 放回首屏） */
export async function updateTodo(
  deps: ActionDeps,
  id: string,
  patch: {
    title?: string;
    dueAtLocal?: string;
    dueHasClock?: boolean;
    ownerKind?: 'me' | 'other' | 'unknown';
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

/** 立即读取 / 停止读取 */
export async function startRead(deps: ActionDeps, trigger: ReadTrigger = 'manual'): Promise<void> {
  const { dispatch } = deps;
  try {
    await invokeCmd('read_start', { trigger });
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

/** 归档今天之前的旧事项 */
export async function archiveBeforeToday(deps: ActionDeps, beforeLocal: string): Promise<void> {
  const { dispatch } = deps;
  try {
    const res = await invokeCmd('todo_archive_before', { beforeLocal });
    dispatch({ type: 'dismissArchiveHint' });
    flash(dispatch, FEEDBACK.archived.replace('{n}', String(res.archived)));
    await deps.reload();
  } catch (e) {
    showError(dispatch, e);
  }
}

/** 切换图钉锁定 */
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

/**
 * 上报四态布局（尺寸与 anchor 一致）。
 * 失败只记录，不打断界面。
 */
export async function reportLayout(
  state: IslandState,
  anchor: 'top' | 'left' | 'right' | 'bottom',
  width: number,
  height: number,
  offset?: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, anchor, width, height, offset });
  } catch {
    /* 布局上报失败不打断交互 */
  }
}

/**
 * 上报拖动坐标（拖动过程中调用）。
 *
 * 锚点与偏移由后端权威判定（最近边 + 迟滞 + 松手吸附），
 * 前端**不传 anchor / offset**，只报指针在岛窗口内的坐标。
 * 失败只记录，不打断交互。
 */
export async function reportDrag(
  state: IslandState,
  width: number,
  height: number,
  dragX: number,
  dragY: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, width, height, dragX, dragY });
  } catch {
    /* 布局上报失败不打断交互 */
  }
}

/**
 * 提交一次拖动（`pointerup` 时调用）。
 *
 * 带上最后的指针坐标并传 `commit: true`，由后端把权威锚点 / 偏移落库。
 * **不要**再额外调 `cfg_patch({patch:{display:{anchor, offset}}})`：
 * 那里用的是窗口相对坐标，会把后端算好的权威值覆盖成错的。
 */
export async function commitDrag(
  state: IslandState,
  width: number,
  height: number,
  dragX: number,
  dragY: number,
): Promise<void> {
  try {
    await invokeCmd('island_layout', { state, width, height, dragX, dragY, commit: true });
  } catch {
    /* 记不住位置时下次启动回到默认 */
  }
}
