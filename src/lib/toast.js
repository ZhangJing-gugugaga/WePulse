/**
 * Toast：只报「已完成」和「失败」，不报进度。
 * 宿主挂在 #toast-host（app 之外），比任何触发面板都活得久 —— 面板卸载后失败提示仍然可见。
 */

import { h, icon, clear } from './dom.js';

const host = () => document.getElementById('toast-host');

export function toast(text, kind = 'ok', ms = 3200) {
  const el = h(
    'div',
    { class: `toast toast--${kind}` },
    icon(kind === 'error' ? 'CircleAlert' : 'CircleCheck', { size: 16 }),
    h('span', {}, text),
  );
  const parent = host();
  if (!parent) return;
  parent.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, ms);
}

export function clearToasts() {
  const parent = host();
  if (parent) clear(parent);
}
