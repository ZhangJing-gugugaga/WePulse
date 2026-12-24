import { useCallback, useEffect, useRef, useState } from 'react';
import type { IslandLayoutArgs, IslandState } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { useStore } from '../state/store';
import { DRAG_THRESHOLD_PX, isDragStarted, toDragPoint } from './dragAnchor';

/**
 * 拖动会话：拖动中只改这里，**不写 React state**。
 * 锚点 / 偏移由后端权威判定，前端只上报指针在岛窗口内的坐标。
 */
interface DragSession {
  startX: number;
  startY: number;
  started: boolean;
  /** 按下时距左上角或所拖边的距离（CSS 像素） */
  grabX: number;
  grabY: number;
  edge?: IslandLayoutArgs['resizeEdge'];
  pointerId: number;
  state: IslandState;
  width: number;
  height: number;
}

export function useWindowDrag(mode: IslandState, motionOff: boolean, onDrop?: () => Promise<void>) {
  const { dispatch } = useStore();
  const [dragging, setDragging] = useState(false);
  const draggingRef = useRef<DragSession | null>(null);
  const islandStateRef = useRef(mode);
  islandStateRef.current = mode;
  // 拖动过程中最多保留一个在途请求。传抓取点，屏幕光标由宿主读取。
  const suppressClick = useRef(false);
  const onDragStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || (e.target as Element).closest('button:not(.wp-preview),input,textarea,select,a')) return;
    suppressClick.current = false;
    const edge = e.currentTarget.dataset.edge as IslandLayoutArgs['resizeEdge'];
    // 不在 pointerdown 立即 setPointerCapture：捕获会把 pointerup 劫持到按钮而内部 span 又可能因状态更新卸载，
    // 导致浏览器不合成 click（真机点胶囊文字无反应的根因）。pointermove/pointerup 已监听在 window 上，足以跟踪拖动。
    draggingRef.current = {
      startX: e.screenX, startY: e.screenY, started: false,
      grabX: edge?.includes('e') ? window.innerWidth - e.clientX : e.clientX,
      grabY: edge?.includes('s') ? window.innerHeight - e.clientY : e.clientY,
      edge, pointerId: e.pointerId, state: islandStateRef.current,
      width: window.innerWidth, height: window.innerHeight,
    };
  }, []);

  useEffect(() => {
    let pending: Promise<void> | null = null;
    let frame = 0;
    const report = (drag: DragSession, commit: boolean) => {
      const point = toDragPoint(drag.grabX, drag.grabY);
      return invokeCmd('island_layout', {
        state: drag.state, width: drag.width, height: drag.height, ...point, commit,
        resizeEdge: drag.edge, motionOff,
      }).catch(() => {
        if (commit) dispatch({ type: 'setBanner', banner: { text: '位置未保存，请重新调整', tone: 'warn' } });
      });
    };
    const onMove = (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag || drag.pointerId !== e.pointerId || drag.state !== islandStateRef.current) return;
      if (!drag.started) {
        if (!isDragStarted(e.screenX - drag.startX, e.screenY - drag.startY, drag.edge ? 2 : DRAG_THRESHOLD_PX)) return;
        drag.started = true;
        suppressClick.current = true;
        setDragging(true);
      }
      if (pending || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (draggingRef.current !== drag || drag.state !== islandStateRef.current) return;
        pending = report(drag, false).finally(() => { pending = null; });
      });
    };
    let clickTimer = 0;
    const finish = async (e: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      draggingRef.current = null;
      cancelAnimationFrame(frame);
      frame = 0;
      if (!drag.started) return;
      // 只抑制本次 pointerup 派生的 click，不能吞掉下一个真实按钮点击。
      clickTimer = window.setTimeout(() => { suppressClick.current = false; }, 0);
      await pending;
      try {
        if (draggingRef.current || drag.state !== islandStateRef.current) return;
        if (e.type === 'pointercancel') {
          await invokeCmd('island_layout', { state: drag.state, motionOff: true }).catch(() => {});
        } else {
          await report(drag, true);
          if (onDrop) await onDrop().catch(() => {});
        }
      } finally {
        if (!draggingRef.current) setDragging(false);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.clearTimeout(clickTimer);
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [onDrop, motionOff, dispatch]);

  const suppressDragClick = (e: React.MouseEvent) => {
    if (suppressClick.current && e.detail > 0) {
      suppressClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  return { dragging, onDragStart, suppressDragClick };
}
