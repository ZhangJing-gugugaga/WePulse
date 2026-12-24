import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { getLook } from './model';
import { useAppearance } from './appearance';
import {
  departure,
  motionOff,
  startGlassHold,
  startGlassSwipe,
  type DepartureOptions,
  type GlassFractureState,
} from './motion';

export function useCompletion(done: boolean, complete: () => void, onBriefClick?: () => void) {
  const p = useAppearance();
  const title = useRef<HTMLButtonElement>(null);
  const [completing, setCompleting] = useState(false);
  const [collapsing, setCollapsing] = useState(false);
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    started: number;
    moved: boolean;
    timer?: number;
    button: HTMLElement;
    glassFx: GlassFractureState | null;
  } | null>(null);
  const suppress = useRef(false);
  const collapseTimer = useRef<number | undefined>(undefined);
  const finishTimer = useRef<number | undefined>(undefined);
  const briefRef = useRef(onBriefClick);
  briefRef.current = onBriefClick;

  function cancel(withRetract = false) {
    const g = pointer.current;
    if (!g) return;
    window.clearTimeout(g.timer);
    g.glassFx?.cleanup();
    g.glassFx = null;
    const btn = g.button;
    delete btn.dataset.pressing;
    delete btn.dataset.ready;
    btn.style.removeProperty('--stroke');
    if (withRetract) {
      btn.dataset.cancelled = 'true';
      window.setTimeout(() => {
        delete btn.dataset.cancelled;
      }, 210);
    }
    pointer.current = null;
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
      window.clearTimeout(collapseTimer.current);
      window.clearTimeout(finishTimer.current);
    },
    [],
  );

  function finish(reverse = false, opts?: DepartureOptions) {
    if (completing || collapsing) return;
    const still = motionOff();
    if (!done && title.current) {
      const target =
        p.skin === 'glass'
          ? title.current.closest<HTMLElement>('.wp-row, .wp-live-row') ?? title.current
          : title.current.querySelector<HTMLElement>('span') ?? title.current;
      departure(target, p.skin, getLook(p, 'panel'), p.method === 'swipe', reverse, {
        ...opts,
        flashCrack: opts?.mesh ? false : true,
      });
    }
    if (!done && !still) {
      // 1. 反馈留在原位，不提前改变列表高度
      setCompleting(true);
      const holdPhase = p.skin === 'glass' ? 145 : 100;
      const collapsePhase = 165;
      // 2. 下方条目连续顺滑补位一次，消除碎片飞散时的 48px 跳位
      collapseTimer.current = window.setTimeout(() => {
        setCollapsing(true);
      }, holdPhase);
      finishTimer.current = window.setTimeout(() => {
        setCompleting(false);
        setCollapsing(false);
        complete();
      }, holdPhase + collapsePhase);
      return;
    }
    complete();
  }

  function down(e: PointerEvent<HTMLButtonElement>) {
    suppress.current = false;
    if (e.button !== 0 || !e.isPrimary || done || completing || collapsing || p.method === 'click') return;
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
      glassFx: null as GlassFractureState | null,
    });
    if (p.method === 'hold') {
      delete button.dataset.nudge;
      delete button.dataset.cancelled;
      button.dataset.pressing = 'true';
      if (p.skin === 'glass') {
        const row = button.closest<HTMLElement>('.wp-row, .wp-live-row');
        const marker = button.querySelector<HTMLElement>('.wp-check-box') ?? button;
        if (row) g.glassFx = startGlassHold(row, marker, p.hold);
      }
      g.timer = window.setTimeout(() => {
        const fx = g.glassFx;
        const opts: DepartureOptions | undefined = fx
          ? { mesh: fx.mesh, slope: fx.slope, origin: fx.origin }
          : undefined;
        cancel(false);
        finish(false, opts);
      }, p.hold);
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
      if (Math.abs(dx) < 8) return;
      const threshold = Math.max(44, Math.min(120, g.button.offsetWidth * 0.42));
      const ready = Math.abs(dx) >= threshold && Math.abs(dy) < Math.abs(dx) * 0.48 + 8;
      if (p.skin === 'glass') {
        if (!g.glassFx) {
          const row = g.button.closest<HTMLElement>('.wp-row, .wp-live-row');
          if (row) g.glassFx = startGlassSwipe(row, g.x, g.y, e.clientX, e.clientY);
        }
        g.glassFx?.update?.(e.clientX, e.clientY, ready);
        g.button.dataset.pressing = dx < 0 ? 'reverse' : 'true';
        if (ready) g.button.dataset.ready = 'true';
        else delete g.button.dataset.ready;
      } else {
        g.button.style.setProperty('--stroke', Math.min(1, Math.abs(dx) / Math.max(1, g.button.offsetWidth)).toString());
        g.button.dataset.pressing = dx < 0 ? 'reverse' : 'true';
        if (ready) g.button.dataset.ready = 'true';
        else delete g.button.dataset.ready;
      }
    }
  }

  function up(e: PointerEvent<HTMLButtonElement>) {
    const g = pointer.current;
    if (!g || g.id !== e.pointerId) return;
    const elapsed = performance.now() - g.started;
    const btn = g.button;
    const moved = g.moved;
    const fx = g.glassFx;
    const opts: DepartureOptions | undefined = fx
      ? { mesh: fx.mesh, slope: fx.slope, origin: fx.origin }
      : undefined;

    if (p.method === 'hold') {
      // 按到一半松手：清晰退回，绝不误完成
      const partialHold = elapsed >= 140;
      cancel(partialHold);
      if (!moved && elapsed < 190) {
        btn.dataset.nudge = 'true';
        window.setTimeout(() => {
          delete btn.dataset.nudge;
        }, 260);
        briefRef.current?.();
      }
      return;
    }

    cancel(false);
    if (p.method !== 'swipe') return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (Math.abs(dx) >= Math.max(44, Math.min(120, btn.offsetWidth * 0.42)) && Math.abs(dy) < Math.abs(dx) * 0.48 + 8) {
      suppress.current = true;
      finish(dx < 0, opts);
    }
  }

  const events = {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: () => cancel(true),
    onLostPointerCapture: () => cancel(false),
  };

  return {
    title,
    finish,
    suppress,
    completing,
    collapsing,
    check: !done && p.method === 'hold' ? events : {},
    swipe: !done && p.method === 'swipe' ? events : {},
    method: p.method,
  };
}
