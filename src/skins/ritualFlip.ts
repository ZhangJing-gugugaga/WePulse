/**
 * 列表平滑补位（FLIP）：
 * React 提交 removeTodo / setTodos 的 DOM 变更发生在微任务里。本工具用 MutationObserver 在浏览器绘制（paint）
 * 之前同步测量并施加初始补偿 transform，使浏览器从来没有机会绘制出「先跳一行再补」的画面；
 * rAF 只负责把补偿偏移按缓动曲线衰减到 0。
 *
 * 要点：
 * - transform 写在外层 .wp-row-slot 上（避免 .wp-row 自身的 transform transition 或入场 CSS 动画覆盖）；
 * - 测量时扣除自身已施加的 translateY，杜绝正反馈震荡；
 * - 任何非活跃偏移目标都会被立即清理内联 transform（绝不留下卡住的残影行）；
 * - 按 data-todo-id 跟踪、全局单实例活跃。
 */
let activeStop: (() => void) | null = null;

function slotOf(el: HTMLElement): HTMLElement {
  const s = el.closest<HTMLElement>('.wp-row-slot');
  return s ?? el;
}

export function observeListReflow(durationMs = 1600): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  if (activeStop) {
    activeStop();
    activeStop = null;
  }

  const findBody = () => document.querySelector<HTMLElement>('.wp-panel-body');
  const basePos = new Map<string, number>();
  const offsets = new Map<string, { from: number; start: number; duration: number; target: HTMLElement }>();
  const appliedY = new Map<HTMLElement, number>();
  const activeTargets = new Set<HTMLElement>();

  const localTop = (el: HTMLElement, target: HTMLElement, body: HTMLElement | null): number => {
    const ownY = appliedY.get(target) ?? 0;
    const r = el.getBoundingClientRect();
    if (!body) return r.top - ownY;
    const br = body.getBoundingClientRect();
    return r.top - ownY - br.top + body.scrollTop;
  };

  function applyTransform(target: HTMLElement, y: number): void {
    if (Math.abs(y) < 0.1) {
      if (appliedY.get(target)) {
        target.style.removeProperty('transform');
        appliedY.set(target, 0);
      }
      return;
    }
    target.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0)`;
    appliedY.set(target, y);
    activeTargets.add(target);
  }

  function syncLayout(now: number): void {
    const body = findBody();
    const rows = body ? [...body.querySelectorAll<HTMLElement>('.wp-row')] : [];
    const seen = new Set<string>();

    // 当前时刻各活跃 key 的视觉偏移
    const curY = new Map<string, number>();
    for (const [key, anim] of offsets) {
      const k = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
      curY.set(key, anim.from * (1 - easeOutCubic(k)));
    }

    for (let i = 0; i < rows.length; i++) {
      const el = rows[i]!;
      const key = el.dataset.todoId || `__row_${i}`;
      seen.add(key);
      const target = slotOf(el);
      const cur = localTop(el, target, body);
      const prev = basePos.get(key);
      if (prev === undefined) {
        basePos.set(key, cur);
        continue;
      }
      const delta = cur - prev;
      if (Math.abs(delta) > 1.2) {
        const nextFrom = (curY.get(key) ?? 0) - delta;
        offsets.set(key, { from: nextFrom, start: now, duration: 290, target });
        basePos.set(key, cur);
        applyTransform(target, nextFrom); // 同步立即生效（paint 前完成）
      }
    }

    for (const key of [...basePos.keys()]) {
      if (!seen.has(key)) {
        basePos.delete(key);
        offsets.delete(key);
      }
    }
  }

  function cleanupDeadTargets(): void {
    for (const target of activeTargets) {
      const stillActive = [...offsets.values()].some((o) => o.target === target);
      if (!stillActive) {
        target.style.removeProperty('transform');
        appliedY.delete(target);
        activeTargets.delete(target);
      }
    }
  }

  const body0 = findBody();
  body0?.querySelectorAll<HTMLElement>('.wp-row').forEach((el, i) => {
    const key = el.dataset.todoId || `__row_${i}`;
    basePos.set(key, localTop(el, slotOf(el), body0));
  });

  let raf = 0;
  let stopped = false;
  const t0 = performance.now();

  const mo = new MutationObserver(() => {
    if (!stopped) {
      const now = performance.now();
      syncLayout(now);
      cleanupDeadTargets();
    }
  });
  if (body0) mo.observe(body0, { childList: true, subtree: true });

  const tick = (now: number) => {
    if (stopped) return;
    syncLayout(now);
    for (const [key, anim] of offsets) {
      if (!anim.target.isConnected) {
        offsets.delete(key);
        continue;
      }
      const k = Math.min(1, Math.max(0, (now - anim.start) / anim.duration));
      const y = anim.from * (1 - easeOutCubic(k));
      if (k >= 1 || Math.abs(y) < 0.12) {
        applyTransform(anim.target, 0);
        offsets.delete(key);
      } else {
        applyTransform(anim.target, y);
      }
    }
    cleanupDeadTargets();

    if (now - t0 < durationMs) {
      raf = requestAnimationFrame(tick);
    } else {
      cleanup();
    }
  };

  function cleanup(): void {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    mo.disconnect();
    for (const el of appliedY.keys()) el.style.removeProperty('transform');
    appliedY.clear();
    activeTargets.clear();
    offsets.clear();
    basePos.clear();
    if (activeStop === cleanup) activeStop = null;
  }

  activeStop = cleanup;
  raf = requestAnimationFrame(tick);
  return cleanup;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}
