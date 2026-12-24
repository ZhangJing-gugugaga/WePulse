import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useAppearance } from '../skins/appearance';

export interface SkinSelectOption {
  value: string;
  label: React.ReactNode;
  /** 纯文本标签（用于 typeahead 与触发器显示省略号；不传给 label ReactNode 时回退 String(label)） */
  text?: string;
  disabled?: boolean;
}

export interface SkinSelectProps {
  value: string;
  options: SkinSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  placeholder?: string;
  title?: string;
}

interface MenuPos {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  flipUp: boolean;
}

/**
 * 皮肤化下拉选择器：替代原生 <select>，杜绝系统黑底蓝条弹层、18 项顶出屏幕底部截断、
 * 以及在 380px 小浮窗内被 overflow 裁切的问题。
 *
 * - 菜单 Portal 到 body，脱离滚动容器与 overflow:hidden 裁切；按可用空间智能向上/下翻转并限制最大高度内滚。
 * - 焦点保持在触发按钮（aria-activedescendant 模式）：↑↓ 移动、Enter 选定、Esc 关闭（拦截冒泡不误关清单）、Tab 自然移出。
 */
export function SkinSelect({
  value,
  options,
  onChange,
  className = 'wp-input',
  disabled = false,
  'aria-label': ariaLabel,
  placeholder = '请选择',
  title,
}: SkinSelectProps): React.ReactElement {
  const p = useAppearance();
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typeBuf = useRef({ text: '', at: 0 });

  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : undefined;
  const selectedText = selected
    ? selected.text ?? (typeof selected.label === 'string' ? selected.label : String(value))
    : placeholder;

  const computePos = useCallback((): MenuPos | null => {
    const btn = triggerRef.current;
    const menu = menuRef.current;
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // 菜单宽度：至少与触发器同宽，长群名适度放宽，但绝不超出视口左右边界
    let width = Math.max(rect.width, 148);
    if (menu) width = Math.min(Math.max(width, Math.min(menu.scrollWidth, 300)), 320);
    width = Math.min(width, vw - 16);

    const naturalH = menu ? menu.scrollHeight : Math.min(options.length * 36 + 10, 280);
    const gap = 6;
    const below = vh - rect.bottom - 8 - gap;
    const above = rect.top - 8 - gap;
    const needed = Math.min(naturalH, 288);
    // 下方放不下完整菜单且上方更宽敞时向上翻转；否则仍在下方但压缩高度内部滚动
    const flipUp = below < Math.min(needed, 160) && above > below;
    const avail = Math.max(96, (flipUp ? above : below) - 4);
    const maxHeight = Math.min(naturalH, 288, avail);
    const height = menu ? Math.min(menu.offsetHeight || maxHeight, maxHeight) : Math.min(naturalH, maxHeight);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const rawTop = flipUp ? rect.top - gap - height : rect.bottom + gap;
    const top = Math.max(8, Math.min(rawTop, vh - height - 8));
    return { left, top, width, maxHeight, flipUp };
  }, [options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    // 打开初始高亮：优先选中当前项，否则第一个可选项
    const firstEnabled = options.findIndex((o) => !o.disabled);
    setActiveIdx(selectedIdx >= 0 && !options[selectedIdx]?.disabled ? selectedIdx : firstEnabled);
    // 先渲染一次菜单拿到真实 scrollHeight 再定最终位置
    const frame = requestAnimationFrame(() => {
      const next = computePos();
      if (next) setPos(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (!open || !pos) return;
    const next = computePos();
    if (next && (Math.abs(next.top - pos.top) > 1 || Math.abs(next.maxHeight - pos.maxHeight) > 1 || Math.abs(next.width - pos.width) > 1 || Math.abs(next.left - pos.left) > 1)) {
      setPos(next);
    }
  });

  // 外部点击 / 失焦 / 滚动跟随 / Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    const onScrollOrResize = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      const next = computePos();
      if (next) setPos(next);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, computePos]);

  // 高亮项滚入可视区（仅滚动菜单自身，不滚动整个页面）
  useEffect(() => {
    if (!open || activeIdx < 0 || !menuRef.current) return;
    const item = menuRef.current.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIdx]);

  const commit = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const moveActive = (delta: number) => {
    if (!options.length) return;
    let next = activeIdx;
    for (let i = 0; i < options.length; i++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) break;
    }
    setActiveIdx(next);
  };

  const onTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) setOpen(true);
      else moveActive(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) setOpen(true);
      else if (activeIdx >= 0) commit(activeIdx);
      return;
    }
    if (e.key === 'Home' && open) {
      e.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setActiveIdx(first);
      return;
    }
    if (e.key === 'End' && open) {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i]!.disabled) {
          setActiveIdx(i);
          break;
        }
      }
      return;
    }
    if (e.key === 'Tab' && open) {
      setOpen(false);
      return;
    }
    // typeahead：连续按键匹配首字符
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      const now = performance.now();
      const buf = typeBuf.current;
      buf.text = now - buf.at < 600 ? buf.text + e.key.toLowerCase() : e.key.toLowerCase();
      buf.at = now;
      const found = options.findIndex(
        (o) => !o.disabled && (o.text ?? (typeof o.label === 'string' ? o.label : '')).toLowerCase().startsWith(buf.text),
      );
      if (found >= 0) {
        if (open) setActiveIdx(found);
        else onChange(options[found]!.value);
      }
    }
  };

  const menu = open
    ? createPortal(
        <div
          ref={menuRef}
          id={`wps-${id}`}
          role="listbox"
          aria-label={ariaLabel}
          className={`wp-sselect-pop${pos?.flipUp ? ' is-up' : ''}${pos ? ' is-ready' : ''}`}
          data-skin={p.skin}
          style={
            pos
              ? {
                  left: pos.left,
                  top: pos.top,
                  width: pos.width,
                  maxHeight: pos.maxHeight,
                  transformOrigin: pos.flipUp ? 'bottom center' : 'top center',
                }
              : { left: -9999, top: 0, width: triggerRef.current?.offsetWidth ?? 200, visibility: 'hidden' }
          }
        >
          {options.map((opt, i) => {
            const isSel = opt.value === value;
            const isAct = i === activeIdx;
            return (
              <div
                key={opt.value || `empty-${i}`}
                id={`wpo-${id}-${i}`}
                data-idx={i}
                role="option"
                aria-selected={isSel}
                aria-disabled={opt.disabled || undefined}
                className={`wp-sselect-opt${isSel ? ' is-selected' : ''}${isAct ? ' is-active' : ''}${opt.disabled ? ' is-disabled' : ''}`}
                onPointerMove={() => {
                  if (!opt.disabled && activeIdx !== i) setActiveIdx(i);
                }}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  commit(i);
                }}
              >
                <span className="wp-sselect-check" aria-hidden="true">
                  {isSel ? <Check size={13} strokeWidth={2.6} /> : null}
                </span>
                <span className="wp-sselect-label">{opt.label}</span>
              </div>
            );
          })}
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={`wps-${id}`}
        aria-haspopup="listbox"
        aria-activedescendant={open && activeIdx >= 0 ? `wpo-${id}-${activeIdx}` : undefined}
        aria-label={ariaLabel}
        title={title ?? (selected ? selectedText : undefined)}
        disabled={disabled}
        className={`${className} wp-sselect${open ? ' is-open' : ''}`}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="wp-sselect-value">{selected ? selected.label : placeholder}</span>
        <ChevronDown className="wp-sselect-caret" size={14} aria-hidden="true" />
      </button>
      {menu}
    </>
  );
}
