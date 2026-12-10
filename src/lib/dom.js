/**
 * 极简 DOM 工具 + 图标。
 *
 * 图标方案：直接复用开源的 lucide（ISC 许可）图标节点，
 * 不自己画路径、不用 emoji、不引第二个图标库。
 */

import { createElement } from 'lucide';
import {
  Activity,
  Archive,
  ArrowUpRight,
  Bell,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Coins,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Flame,
  Folder,
  FolderTree,
  Hash,
  Info,
  Layers,
  Lightbulb,
  Link2,
  ListTodo,
  LoaderCircle,
  MessagesSquare,
  Moon,
  Pin,
  Plus,
  Quote,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sun,
  Timer,
  TrendingUp,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide';

const ICONS = {
  Activity,
  Archive,
  ArrowUpRight,
  Bell,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Coins,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Flame,
  Folder,
  FolderTree,
  Hash,
  Info,
  Layers,
  Lightbulb,
  Link2,
  ListTodo,
  LoaderCircle,
  MessagesSquare,
  Moon,
  Pin,
  Plus,
  Quote,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Sun,
  Timer,
  TrendingUp,
  Users,
  Wifi,
  WifiOff,
  X,
};

export const ICON_NAMES = Object.keys(ICONS);

/**
 * 生成一个线性 SVG 图标。
 * @param {string} name  ICONS 里的键
 * @param {object} [opt] { size=16, stroke=1.75, className }
 */
export function icon(name, opt = {}) {
  const node = ICONS[name];
  if (!node) {
    // 图标缺失时返回空占位，不静默画一个错的图
    const span = document.createElement('span');
    span.className = 'icon icon--missing';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  const { size = 16, stroke = 1.75, className = '' } = opt;
  const svg = createElement(node, {
    width: size,
    height: size,
    'stroke-width': stroke,
    class: `icon ${className}`.trim(),
    'aria-hidden': 'true',
    focusable: 'false',
  });
  return svg;
}

const SVG_TAGS = new Set([
  'svg',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
  'polygon',
  'ellipse',
  'g',
  'text',
  'defs',
  'linearGradient',
  'stop',
]);

function createEl(tag) {
  return SVG_TAGS.has(tag)
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
}

/**
 * 建元素。props 里 class / dataset / on* / aria-* / style 都直接落到属性上。
 * SVG 标签走 createElementNS，属性一律 setAttribute（SVG 的 className 不是字符串）。
 */
export function h(tag, props = {}, ...children) {
  const el = createEl(tag);
  const isSvg = SVG_TAGS.has(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') {
      if (isSvg) el.setAttribute('class', v);
      else el.className = v;
    } else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (!isSvg && k in el && k !== 'list' && typeof v !== 'object') {
      try {
        el[k] = v;
      } catch {
        el.setAttribute(k, String(v));
      }
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(parent, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    parent.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return parent;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

/** 把带 data-icon 的占位 span 换成真 SVG（给 index.html 里的静态骨架用） */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((slot) => {
    const svg = icon(slot.dataset.icon, { size: Number(slot.dataset.size) || 16 });
    svg.setAttribute('aria-hidden', 'true');
    slot.replaceWith(svg);
  });
}

// ── 状态块：加载 / 空 / 错误 ────────────────────────────────

/** 骨架屏：只在被替换的容器内部出现，不遮全屏 */
export function skeletonRows(count = 3, height = 56) {
  return h(
    'div',
    { class: 'skeleton', 'aria-hidden': 'true' },
    Array.from({ length: count }, () => h('div', { class: 'skeleton__row', style: { height: `${height}px` } })),
  );
}

export function emptyState({ title, hint, action }) {
  return h(
    'div',
    { class: 'state state--empty' },
    icon('Search', { size: 20, className: 'state__icon' }),
    h('p', { class: 'state__title' }, title),
    hint ? h('p', { class: 'state__hint' }, hint) : null,
    action || null,
  );
}

/** 错误态：说清哪里错 + 怎么改 + 数据没丢（由调用方保留原内容） */
export function errorState({ message, onRetry }) {
  return h(
    'div',
    { class: 'state state--error', role: 'alert' },
    icon('CircleAlert', { size: 20, className: 'state__icon' }),
    h('p', { class: 'state__title' }, message || '读取失败'),
    h('p', { class: 'state__hint' }, '数据没有丢失，可以直接重试'),
    onRetry
      ? h('button', { type: 'button', class: 'btn btn--ghost', onClick: onRetry }, icon('RefreshCw'), '重试')
      : null,
  );
}

/** 局部加载：替换按钮内容用，不改变按钮尺寸 */
export function spinner(size = 16) {
  return icon('LoaderCircle', { size, className: 'icon--spin' });
}
