import type { Bucket } from '../ipc/contract';

const KEY = 'wepulse.focusTodo.v1';
const INTENT_KEY = 'wepulse.panelIntent.v1';
const GAP_KEY = 'wepulse.settingsGap.v1';
const TTL_MS = 5000;

export type TriageLens = 'all' | 'overdue' | 'decision' | 'followUp' | 'client' | 'projects';

export interface PanelIntent {
  bucket?: Bucket;
  lens?: TriageLens;
  todoId?: string;
}

export interface SettingsGapIntent {
  groupId: string;
  from: string;
  to: string;
}

export function requestFocusTodo(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ id, at: Date.now() }));
  } catch { /* 存储受限时静默忽略 */ }
}

export function consumeFocusTodo(): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    localStorage.removeItem(KEY);
    const parsed = JSON.parse(raw) as { id?: unknown; at?: unknown };
    if (typeof parsed.id === 'string' && typeof parsed.at === 'number' && Date.now() - parsed.at <= TTL_MS) {
      return parsed.id;
    }
  } catch { /* 损坏数据直接忽略 */ }
  return null;
}

export function onFocusTodo(handler: (id: string) => void): () => void {
  const check = () => {
    const id = consumeFocusTodo();
    if (id) handler(id);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY && e.newValue) check();
  };
  const onShow = () => {
    if (!document.hidden) check();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', onShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', onShow);
  };
}

export function requestPanelIntent(intent: PanelIntent): void {
  try {
    localStorage.setItem(INTENT_KEY, JSON.stringify({ ...intent, at: Date.now() }));
  } catch { /* ignore */ }
}

export function consumePanelIntent(): PanelIntent | null {
  try {
    const raw = localStorage.getItem(INTENT_KEY);
    if (!raw) return null;
    localStorage.removeItem(INTENT_KEY);
    const parsed = JSON.parse(raw) as PanelIntent & { at?: unknown };
    if (typeof parsed.at === 'number' && Date.now() - parsed.at <= TTL_MS) {
      const { at: _at, ...rest } = parsed;
      return rest;
    }
  } catch { /* ignore */ }
  return null;
}

export function onPanelIntent(handler: (intent: PanelIntent) => void): () => void {
  const check = () => {
    const intent = consumePanelIntent();
    if (intent) handler(intent);
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === INTENT_KEY && e.newValue) check();
  };
  const onShow = () => {
    if (!document.hidden) check();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', onShow);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', check);
    document.removeEventListener('visibilitychange', onShow);
  };
}

export function requestSettingsGap(gap: SettingsGapIntent): void {
  try {
    localStorage.setItem(GAP_KEY, JSON.stringify({ ...gap, at: Date.now() }));
  } catch { /* ignore */ }
}

export function consumeSettingsGap(): SettingsGapIntent | null {
  try {
    const raw = localStorage.getItem(GAP_KEY);
    if (!raw) return null;
    localStorage.removeItem(GAP_KEY);
    const parsed = JSON.parse(raw) as SettingsGapIntent & { at?: unknown };
    if (
      typeof parsed.groupId === 'string' &&
      typeof parsed.from === 'string' &&
      typeof parsed.to === 'string' &&
      typeof parsed.at === 'number' &&
      Date.now() - parsed.at <= 30_000
    ) {
      return { groupId: parsed.groupId, from: parsed.from, to: parsed.to };
    }
  } catch { /* ignore */ }
  return null;
}
