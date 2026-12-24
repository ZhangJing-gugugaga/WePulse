import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { getLook } from './model';
import { useAppearance } from './appearance';
import { motionOff } from './motion';
import { startHoldRig, type RigHandle } from './ritualRig';
import { playExit, rememberRitualTitle } from './ritualMotion';

/**
 * 完成手势统一 Hook（六套皮肤可逆物理动效）：
 * - 默认「点一下圆圈」立即完成；可选「长按圆圈」（可看蓄力与卷起/碎裂仪式）和「横划标题」。
 * - 去卡点原则：完成一旦触发立即调用 complete() 移除数据、下方条目自然补位；
 *   飞行仪式在 Fixed 舞台层独立播完，不延迟删数据、不把真实行设透明长时间留白条。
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

    if (!done && row && !still) {
      const look = getLook(p, 'panel');
      const id = todoId ?? `__row__${Date.now()}`;
      const text = row.querySelector('.wp-row-title, .wp-live-row-title')?.textContent ?? '';
      rememberRitualTitle(id, text);

      let takeover = g?.rig?.takeOver();
      if (!takeover) {
        const rig = startHoldRig(row, p.skin, look, 120, false);
        if (rig) {
          rig.setProgress(0.35);
          takeover = rig.takeOver();
        }
      }
      if (takeover) {
        void playExit({
          todoId: id,
          skin: p.skin,
          look,
          slash: p.method === 'swipe' || reverse,
          takeover,
          sourceRow: row,
        }).catch(() => {
          takeover?.host.remove();
        });
      }
    }

    // 防连消：长按/手势到点在计时器内完成时，用户鼠标随后松开会落在刚补位的新一行上产生残余 click；
    // 捕获阶段拦截完成后 420ms 内落在列表行上的 click（最多只吞一次），确保一次只完成一条。
    if (p.method !== 'click') {
      const doneAt = performance.now();
      const swallow = (ev: MouseEvent) => {
        const now = performance.now();
        const target = ev.target as HTMLElement | null;
        window.removeEventListener('click', swallow, true);
        if (now - doneAt < 420 && target && target.closest('.wp-row, .wp-panel-body')) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      };
      window.addEventListener('click', swallow, true);
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 450);
    }
    // 立即提交完成，不等待动画结束——待办马上消得掉
    complete();
  }

  function down(e: PointerEvent<HTMLButtonElement>) {
    suppress.current = false;
    if (e.button !== 0 || !e.isPrimary || done || firedRef.current || p.method === 'click') return;
    const button = e.currentTarget;
    button.setPointerCapture(e.pointerId);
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
      const partialHold = elapsed >= 120;
      const moved = g.moved;
      const btn = g.button;
      cancel(partialHold);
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
    suppress,
    completing,
    collapsing,
    check: !done && p.method === 'hold' ? events : {},
    swipe: !done && p.method === 'swipe' ? events : {},
    method: p.method,
  };
}
