import { useSyncExternalStore } from 'react';
import type { IsoLocal } from '../ipc/contract';

export interface FollowUpLogEntry {
  id: string;
  at: string;
  note: string;
  newDueAt?: IsoLocal;
  nextCheckAt?: IsoLocal;
}

export interface TodoHandoff {
  assignee: string;
  mode: 'followUp' | 'dropped';
  reason?: string;
  at: string;
}

export interface TodoPmMeta {
  blocking?: { active: boolean; reason: string };
  nextCheckAt?: IsoLocal;
  originalDueAt?: IsoLocal;
  urgeLogs?: FollowUpLogEntry[];
  handoff?: TodoHandoff;
  remindOnly?: boolean;
  remindTarget?: string;
  clientUrgent?: boolean;
  versionTag?: string;
  evidenceUncertain?: string;
  suggestedAssignee?: string;
  /** 仅标记复制过催办语，不视作已催办 */
  lastCopiedUrgeAt?: string;
}

export type SortMode = 'default' | 'blockingFirst';

export interface PmStoreData {
  todos: Record<string, TodoPmMeta>;
  followUpReminders: boolean;
  ackedGapKeys: string[];
  sortMode: SortMode;
  panelExpanded: boolean;
}

const STORAGE_KEY = 'wepulse.pmMeta.v1';

export const DEFAULT_PM_STORE: PmStoreData = {
  todos: {},
  followUpReminders: true,
  ackedGapKeys: [],
  sortMode: 'default',
  panelExpanded: false,
};

function readStore(): PmStoreData {
  if (typeof localStorage === 'undefined') return DEFAULT_PM_STORE;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PM_STORE;
    const parsed = JSON.parse(raw) as Partial<PmStoreData>;
    return {
      todos: parsed.todos && typeof parsed.todos === 'object' ? parsed.todos : {},
      followUpReminders: parsed.followUpReminders !== false,
      ackedGapKeys: Array.isArray(parsed.ackedGapKeys)
        ? parsed.ackedGapKeys.filter((k): k is string => typeof k === 'string')
        : [],
      sortMode: parsed.sortMode === 'blockingFirst' ? 'blockingFirst' : 'default',
      panelExpanded: parsed.panelExpanded === true,
    };
  } catch {
    return DEFAULT_PM_STORE;
  }
}

let current: PmStoreData = readStore();
const listeners = new Set<() => void>();

function publish(next: PmStoreData): void {
  current = next;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* 存储受限时仅保内存态 */
    }
  }
  listeners.forEach((fn) => fn());
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY || e.key === null) {
      current = readStore();
      listeners.forEach((fn) => fn());
    }
  });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getPmStore(): PmStoreData {
  return current;
}

export function usePmStore(): PmStoreData {
  return useSyncExternalStore(subscribe, () => current, () => DEFAULT_PM_STORE);
}

export function getTodoMeta(id: string): TodoPmMeta {
  return current.todos[id] ?? {};
}

export function seedTodoMetaIfAbsent(entries: Record<string, TodoPmMeta>): void {
  let changed = false;
  const nextTodos = { ...current.todos };
  for (const [id, meta] of Object.entries(entries)) {
    if (!nextTodos[id]) {
      nextTodos[id] = meta;
      changed = true;
    } else {
      const merged = { ...meta, ...nextTodos[id] };
      if (JSON.stringify(merged) !== JSON.stringify(nextTodos[id])) {
        nextTodos[id] = merged;
        changed = true;
      }
    }
  }
  if (changed) {
    publish({ ...current, todos: nextTodos });
  }
}

export function patchTodoMeta(id: string, patch: Partial<TodoPmMeta>): void {
  const prev = current.todos[id] ?? {};
  const next: TodoPmMeta = { ...prev, ...patch };
  publish({
    ...current,
    todos: { ...current.todos, [id]: next },
  });
}

export function appendUrgeLog(
  id: string,
  entry: Omit<FollowUpLogEntry, 'id' | 'at'> & { at?: string },
  originalDueAt?: IsoLocal,
): FollowUpLogEntry {
  const prev = current.todos[id] ?? {};
  const record: FollowUpLogEntry = {
    id: `urge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    at: entry.at ?? new Date().toISOString(),
    note: entry.note.trim(),
    ...(entry.newDueAt ? { newDueAt: entry.newDueAt } : {}),
    ...(entry.nextCheckAt ? { nextCheckAt: entry.nextCheckAt } : {}),
  };
  const next: TodoPmMeta = {
    ...prev,
    originalDueAt: prev.originalDueAt ?? originalDueAt,
    nextCheckAt: entry.nextCheckAt ?? prev.nextCheckAt,
    urgeLogs: [record, ...(prev.urgeLogs ?? [])],
  };
  publish({
    ...current,
    todos: { ...current.todos, [id]: next },
  });
  return record;
}

export function setFollowUpReminders(enabled: boolean): void {
  if (current.followUpReminders === enabled) return;
  publish({ ...current, followUpReminders: enabled });
}

export function setSortMode(sortMode: SortMode): void {
  if (current.sortMode === sortMode) return;
  publish({ ...current, sortMode });
}

export function setPanelExpanded(panelExpanded: boolean): void {
  if (current.panelExpanded === panelExpanded) return;
  publish({ ...current, panelExpanded });
}

export function gapSignature(groupId: string, from: string, to: string): string {
  return `${groupId}|${from}|${to}`;
}

export function ackGapKeys(keys: string[]): void {
  const set = new Set([...current.ackedGapKeys, ...keys]);
  publish({ ...current, ackedGapKeys: Array.from(set) });
}

export function resetPmStore(): void {
  publish({ ...DEFAULT_PM_STORE, todos: {} });
}
