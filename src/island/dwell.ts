export const HOVER_DELAY_MS = 180;
export const DETACH_HOLD_MS = 20_000;
export const TOAST_TTL_MS = 20_000;
export const CAPSULE_LEAVE_DWELL_MS = 20_000;

export function dwellTime(kind: 'toast' | 'floating' | 'preview' | 'brush', hovered: boolean, pinned: boolean) {
  if (hovered || (kind === 'floating' && pinned)) return null;
  return { toast: TOAST_TTL_MS, floating: DETACH_HOLD_MS, preview: CAPSULE_LEAVE_DWELL_MS, brush: 1800 }[kind];
}
