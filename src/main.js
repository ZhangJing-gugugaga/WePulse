/**
 * WePulse 前端入口。
 *
 * 职责：视图路由、顶栏状态条、设置抽屉、主题切换、手动回溯。
 * 所有数据都从 src/api/ipc.js 拿 —— view 不感知运行在 Tauri 还是纯浏览器。
 */

import { api, runtime } from './api/ipc.js';
import { h, icon, clear, hydrateIcons } from './lib/dom.js';
import { toast } from './lib/toast.js';
import { createSettingsDrawer } from './components/settings.js';

import { renderDashboard } from './views/dashboard.js';
import { renderInsights } from './views/insights.js';
import { renderInspiration } from './views/inspiration.js';
import { renderAnalytics } from './views/analytics.js';
import { renderLedger } from './views/ledger.js';

const VIEWS = [
  { key: 'dashboard', label: '待办看板', icon: 'ListTodo', render: renderDashboard },
  { key: 'insights', label: '话题洞察', icon: 'MessagesSquare', render: renderInsights },
  { key: 'inspiration', label: '灵感墙', icon: 'Lightbulb', render: renderInspiration },
  { key: 'analytics', label: '热力与检索', icon: 'Flame', render: renderAnalytics },
  { key: 'ledger', label: '运行台账', icon: 'Activity', render: renderLedger },
];

const TRAY_LABEL = {
  idle: '静默待机',
  thinking: '正在补扫',
  alert: '有新待办',
  sleeping: '免打扰',
};

const app = document.getElementById('app');
const viewRoot = document.getElementById('view-root');
const navList = document.getElementById('nav-list');
const statusBody = document.getElementById('statusbar-body');
const navNote = document.getElementById('nav-runtime-note');

const ctx = {
  api,
  status: null,
  reportCounts: (counts) => {
    const el = navList.querySelector('[data-count="dashboard"]');
    if (el && counts?.open != null) el.textContent = String(counts.open);
  },
};

// ── 主题：默认跟随系统，用户手动覆盖才例外 ─────────────────────────────

const THEME_KEY = 'wepulse-theme';

function storedTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

function systemTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
}

function initTheme() {
  // 首帧前的内联脚本已经定过一次，这里只负责后续切换与跟随系统
  if (!document.documentElement.dataset.theme) applyTheme(systemTheme());

  document.getElementById('btn-theme')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* 无痕模式下存不了就算了，本次会话内仍生效 */
    }
    toast(next === 'dark' ? '已切到深色' : '已切到浅色', 'ok', 1800);
  });

  // 用户没手动覆盖过时，跟随系统变化
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (!storedTheme()) applyTheme(systemTheme());
  });
}

// ── 顶栏状态条 ──────────────────────────────────────────────────────────

function relTime(iso) {
  const diff = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (diff < 1) return '刚刚';
  if (diff < 60) return `${diff} 分钟前`;
  const h = Math.round(diff / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

function renderStatus() {
  clear(statusBody);
  const s = ctx.status;
  if (!s) {
    statusBody.appendChild(h('span', { class: 'stat__label' }, '正在读取运行状态…'));
    return;
  }

  const ratio = s.cost_limit_month ? Math.min(1, s.cost_month / s.cost_limit_month) : 0;

  statusBody.appendChild(
    h(
      'span',
      { class: 'traychip', title: '托盘状态灯' },
      h('span', { class: `lamp lamp--${s.tray}`, 'aria-hidden': 'true' }),
      h('span', {}, TRAY_LABEL[s.tray] || s.tray),
    ),
  );
  statusBody.appendChild(h('span', { class: 'stat__sep', 'aria-hidden': 'true' }));
  statusBody.appendChild(
    h(
      'span',
      { class: 'stat' },
      icon(s.wechat_connected ? 'Wifi' : 'WifiOff', { size: 14 }),
      h('span', { class: 'stat__label' }, '微信'),
      h('span', { class: 'stat__value' }, s.wechat_connected ? '已连接' : '未连接'),
    ),
  );
  statusBody.appendChild(
    h(
      'span',
      { class: 'stat' },
      h('span', { class: 'stat__label' }, '巡检'),
      h('span', { class: 'stat__value num' }, `${s.scanned_groups} 群 / ${s.scanned_messages} 条`),
    ),
  );
  statusBody.appendChild(
    h(
      'span',
      { class: 'stat' },
      h('span', { class: 'stat__label' }, '上次扫描'),
      h('time', { class: 'stat__value', datetime: s.last_scan }, relTime(s.last_scan)),
    ),
  );
  statusBody.appendChild(h('span', { class: 'stat__sep', 'aria-hidden': 'true' }));
  statusBody.appendChild(
    h(
      'span',
      { class: 'stat' },
      h('span', { class: 'stat__label' }, '今日'),
      h('span', { class: 'stat__value stat__value--strong num' }, `¥${s.cost_today.toFixed(2)}`),
    ),
  );
  statusBody.appendChild(
    h(
      'span',
      { class: 'stat' },
      h('span', { class: 'stat__label' }, '本月'),
      h('span', { class: 'stat__value num' }, `¥${s.cost_month.toFixed(2)} / ¥${s.cost_limit_month}`),
      h(
        'span',
        { class: 'costbar', 'aria-hidden': 'true' },
        h('span', { class: `costbar__fill ${ratio >= 0.8 ? 'costbar__fill--warn' : ''}`, style: { width: `${ratio * 100}%` } }),
      ),
    ),
  );
}

async function refreshStatus() {
  try {
    ctx.status = await api.wp_get_status();
  } catch (err) {
    ctx.status = null;
    clear(statusBody);
    statusBody.appendChild(
      h(
        'span',
        { class: 'stat' },
        icon('CircleAlert', { size: 14 }),
        h('span', { class: 'stat__value' }, String(err?.message || err)),
      ),
    );
    return;
  }
  renderStatus();
}

// ── 手动回溯 ────────────────────────────────────────────────────────────

async function scanNow(btn) {
  const hours = Number(document.getElementById('scan-hours')?.value || 24);
  const label = btn.querySelector('span:last-child');
  const original = label?.textContent;
  btn.disabled = true;
  if (label) label.textContent = '补扫中…';
  try {
    const res = await api.wp_scan_now({ hours });
    toast(
      res.skipped_silent
        ? '这一段没有需要跟进的任务，已静默跳过'
        : `补扫 ${res.scanned_messages} 条消息，新增 ${res.new_todos} 条待办（窗口重合 ${res.window_overlap_min} 分钟）`,
      'ok',
      4200,
    );
    await refreshStatus();
    await route(currentView(), { force: true });
  } catch (err) {
    toast(String(err?.message || err), 'error');
  } finally {
    btn.disabled = false;
    if (label) label.textContent = original || '回溯历史';
  }
}

// ── 导航与路由 ──────────────────────────────────────────────────────────

function renderNav() {
  clear(navList);
  for (const v of VIEWS) {
    navList.appendChild(
      h(
        'li',
        {},
        h(
          'button',
          {
            type: 'button',
            class: 'navitem',
            dataset: { view: v.key },
            onClick: () => {
              window.location.hash = `#/${v.key}`;
            },
          },
          icon(v.icon, { size: 16 }),
          h('span', { class: 'navitem__label' }, v.label),
          v.key === 'dashboard' ? h('span', { class: 'navitem__count num', dataset: { count: v.key } }, '') : null,
        ),
      ),
    );
  }
}

function currentView() {
  const key = window.location.hash.replace(/^#\/?/, '');
  return VIEWS.some((v) => v.key === key) ? key : 'dashboard';
}

function markNav(key) {
  navList.querySelectorAll('.navitem').forEach((el) => {
    if (el.dataset.view === key) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

let routeToken = 0;

async function route(key, { force = false } = {}) {
  const view = VIEWS.find((v) => v.key === key) || VIEWS[0];
  if (!force && viewRoot.dataset.view === view.key) return;
  const token = ++routeToken;
  viewRoot.dataset.view = view.key;
  markNav(view.key);
  app.dataset.boot = 'ready';

  clear(viewRoot);
  viewRoot.appendChild(h('div', { class: 'view' }, h('div', { class: 'skeleton' }, h('div', { class: 'skeleton__row', style: { height: '96px' } }), h('div', { class: 'skeleton__row', style: { height: '240px' } }))));

  try {
    await view.render(viewRoot, ctx);
  } catch (err) {
    if (token !== routeToken) return;
    clear(viewRoot);
    viewRoot.appendChild(
      h(
        'div',
        { class: 'view' },
        h(
          'div',
          { class: 'state state--error', role: 'alert' },
          icon('CircleAlert', { size: 20, className: 'state__icon' }),
          h('p', { class: 'state__title' }, '这个视图没能加载出来'),
          h('p', { class: 'state__hint' }, String(err?.message || err)),
          h(
            'button',
            { type: 'button', class: 'btn', onClick: () => route(view.key, { force: true }) },
            icon('RefreshCw', { size: 14 }),
            '重试',
          ),
        ),
      ),
    );
  }
}

// ── 启动 ────────────────────────────────────────────────────────────────

hydrateIcons();
initTheme();
renderNav();

const drawer = createSettingsDrawer({
  api,
  onSaved: async () => {
    await refreshStatus();
    if (currentView() === 'dashboard') await route('dashboard', { force: true });
  },
});

document.getElementById('btn-settings')?.addEventListener('click', () => drawer.open());
document.getElementById('btn-scan')?.addEventListener('click', (e) => scanNow(e.currentTarget));

window.addEventListener('hashchange', () => route(currentView()));

navNote.textContent = runtime.mode === 'tauri' ? 'Tauri IPC · 真实命令层' : '浏览器预览 · Mock 数据';
navNote.title =
  runtime.mode === 'tauri'
    ? '正在通过 Tauri 调用 src-tauri 的 Rust 命令'
    : '未检测到 window.__TAURI__，数据来自 src/mock/data.js，结构与 Rust 侧一致';

await refreshStatus();
await route(currentView());
