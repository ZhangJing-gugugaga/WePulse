import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { getLook } from './model';
import { useAppearance } from './appearance';
import { motionOff } from './motion';
import { startHoldRig, markSourceHolding, type RigHandle } from './ritualRig';
import { playExit, rememberRitualTitle } from './ritualMotion';
import { observeListReflow } from './ritualFlip';

/** 最近一次「长按到点自动完成」的坐标与时刻，仅用于忽略随后那一次落在圆圈上的松手 click */
let holdReleaseGuard: { at: number; x: number; y: number } | null = null;

function markHoldReleaseGuard(x: number, y: number): void {
  holdReleaseGuard = { at: performance.now(), x, y };
}

function shouldIgnoreCheckClick(ev: { detail: number; clientX: number; clientY: number }): boolean {
  if (!holdReleaseGuard || ev.detail === 0) return false;
  const g = holdReleaseGuard;
  if (performance.now() - g.at > 420) return false;
  if (Math.hypot(ev.clientX - g.x, ev.clientY - g.y) > 28) return false;
  holdReleaseGuard = null; // 最多只吞一次
  return true;
}

/**
 * 完成手势统一 Hook（六套皮肤可逆物理动效）：
 * - 默认「点一下圆圈」立即完成；可选「长按圆圈」和「横划标题」。
 * - 新时序：触发完成先播「原位完成特写」（纸卷卷满/裂纹满网/落印合版，约 70~300ms），特写到位那一帧才 complete()
 *   移除数据；舞台在收槽的同时飞走，下方行由 observeListReflow 平滑 FLIP 补位，绝不瞬移撞穿特效。
 * - 长按提前松手：HoldRig 弹性摊开 / 裂纹平复复原，任务不消失。
 */
export function useCompletion(
  done: boolean,
  complete: () => void,
  onBriefClick?: () => void,
  todoId?: string,
) {
  const p = useAppearance();
  const title = useRef<HTMLButtonElement>(null);
  const [completing] = useState(false);
  const [collapsing] = useState(false);
  const firedRef = useRef(false);
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    started: number;
    moved: boolean;
    timer?: number;
    button: HTMLElement;
    rig: RigHandle | null;
  } | null>(null);
  const suppress = useRef(false);
  const briefRef = useRef(onBriefClick);
  briefRef.current = onBriefClick;
  const completeRef = useRef(complete);
  completeRef.current = complete;

  // 样片试体验完成后 900ms 恢复未完成态时，必须允许再次体验（否则 firedRef 永远锁死）
  useEffect(() => {
    if (!done) firedRef.current = false;
  }, [done]);

  function resetButtonVisual(btn: HTMLElement) {
    delete btn.dataset.pressing;
    delete btn.dataset.ready;
    btn.style.removeProperty('--stroke');
  }

  function cancel(withRetract = false) {
    const g = pointer.current;
    if (!g) return;
    window.clearTimeout(g.timer);
    resetButtonVisual(g.button);
    pointer.current = null;
    if (g.rig) {
      g.rig.cancel();
    } else if (withRetract) {
      g.button.dataset.cancelled = 'true';
      window.setTimeout(() => {
        delete g.button.dataset.cancelled;
      }, 200);
    }
  }

  useEffect(() => {
    const onBlur = () => cancel(false);
    window.addEventListener('blur', onBlur);
    return () => {
      cancel(false);
      window.removeEventListener('blur', onBlur);
    };
  }, [p, done]);

  useEffect(
    () => () => {
      const g = pointer.current;
      if (g?.rig) g.rig.disposeNow();
      cancel(false);
    },
    [],
  );

  function finish(reverse = false) {
    if (firedRef.current || completing || collapsing) return;
    if (!done) firedRef.current = true;

    const g = pointer.current;
    if (g) {
      window.clearTimeout(g.timer);
      resetButtonVisual(g.button);
      pointer.current = null;
    }

    const row = title.current?.closest<HTMLElement>('.wp-row, .wp-live-row') ?? null;
    const still = motionOff();

    if (done || !row || still) {
      completeRef.current();
      return;
    }

    const look = getLook(p, 'panel');
    const id = todoId ?? `__row__${Date.now()}`;
    const text = row.querySelector('.wp-row-title, .wp-live-row-title')?.textContent ?? '';
    rememberRitualTitle(id, text);

    // 立刻在原行上建立/接管蓄力舞台并隐藏真实行视觉内容
    let takeover = g?.rig?.takeOver();
    if (!takeover) {
      const rig = startHoldRig(row, p.skin, look, 160, true);
      if (rig) {
        rig.setProgress(p.method === 'swipe' ? 0.55 : 0.32);
        takeover = rig.takeOver();
      }
    }

    // 监听整个离场窗口内的列表位移，把 React 移除行引起的跳变转为平滑 FLIP
    observeListReflow(1900);

    if (takeover && p.method === 'hold') markSourceHolding(row, true);

    // 长按定时器到点自动完成时鼠标往往还按着，稍后松手可能落在补位的新一行圆圈上。
    // 只记录本次手势位置与时间，由圆圈按钮自身的 onClick 判定忽略（绝不注册全局 click 拦截，绝不误吞撤销）。
    if (p.method === 'hold' && g) {
      markHoldReleaseGuard(g.x, g.y);
    }

    if (!takeover) {
      completeRef.current();
      return;
    }

    void playExit({
      todoId: id,
      skin: p.skin,
      look,
      slash: p.method === 'swipe' || reverse,
      takeover,
      sourceRow: row,
      fast: p.method !== 'hold',
      onCloseSlot: () => {
        completeRef.current();
      },
    }).catch((err) => {
      console.error('[wepulse] exit ritual failed:', err);
      takeover?.dispose();
      completeRef.current();
    });
  }

  function down(e: PointerEvent<HTMLButtonElement>) {
    suppress.current = false;
    if (e.button !== 0 || !e.isPrimary || done || firedRef.current || p.method === 'click') return;
    const button = e.currentTarget;
    try {
      button.setPointerCapture(e.pointerId);
    } catch {
      // 某些自动化合成事件不支持 capture，忽略即可
    }
    const g = (pointer.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      started: performance.now(),
      moved: false,
      button,
      timer: undefined as number | undefined,
      rig: null as RigHandle | null,
    });
    const row = button.closest<HTMLElement>('.wp-row, .wp-live-row');
    if (p.method === 'hold') {
      delete button.dataset.nudge;
      delete button.dataset.cancelled;
      button.dataset.pressing = 'true';
      if (row) g.rig = startHoldRig(row, p.skin, getLook(p, 'panel'), p.hold, false);
      g.timer = window.setTimeout(() => {
        finish(false);
      }, p.hold);
    } else {
      if (row) g.rig = startHoldRig(row, p.skin, getLook(p, 'panel'), p.hold, true);
    }
  }

  function move(e: PointerEvent<HTMLButtonElement>) {
    const g = pointer.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (p.method === 'hold') {
      if (Math.hypot(dx, dy) > 13) {
        g.moved = true;
        cancel(true);
      }
    } else {
      if (Math.hypot(dx, dy) > 7) suppress.current = true;
      if (Math.abs(dy) > 27 || (Math.abs(dx) > 8 && Math.abs(dy) > Math.abs(dx) * 0.58 + 7)) {
        cancel(true);
        return;
      }
      const threshold = Math.max(44, Math.min(120, g.button.offsetWidth * 0.42));
      const prog = Math.min(1, Math.abs(dx) / threshold);
      g.rig?.setProgress(prog);
      g.button.style.setProperty('--stroke', prog.toFixed(3));
      g.button.dataset.pressing = dx < 0 ? 'reverse' : 'true';
      const ready = Math.abs(dx) >= threshold && Math.abs(dy) < Math.abs(dx) * 0.48 + 8;
      if (ready) g.button.dataset.ready = 'true';
      else delete g.button.dataset.ready;
    }
  }

  function up(e: PointerEvent<HTMLButtonElement>) {
    const g = pointer.current;
    if (!g || g.id !== e.pointerId) return;
    const elapsed = performance.now() - g.started;

    if (p.method === 'hold') {
      const moved = g.moved;
      const btn = g.button;
      cancel(elapsed >= 120);
      if (!moved && elapsed < 170) {
        btn.dataset.nudge = 'true';
        window.setTimeout(() => {
          delete btn.dataset.nudge;
        }, 240);
        briefRef.current?.();
      }
      return;
    }

    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    const ready =
      Math.abs(dx) >= Math.max(44, Math.min(120, g.button.offsetWidth * 0.42)) &&
      Math.abs(dy) < Math.abs(dx) * 0.48 + 8;
    if (ready) {
      suppress.current = true;
      finish(dx < 0);
    } else {
      cancel(true);
    }
  }

  const events = {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: () => cancel(true),
    onLostPointerCapture: () => {
      if (pointer.current) cancel(true);
    },
  };

  return {
    title,
    finish: () => finish(false),
    shouldIgnoreCheckClick,
    suppress,
    completing,
    collapsing,
    check: !done && p.method === 'hold' ? events : {},
    swipe: !done && p.method === 'swipe' ? events : {},
    method: p.method,
  };
}
