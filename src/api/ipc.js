/**
 * IPC 适配层 —— view 层唯一的数据入口。
 *
 * 契约来源：CONTRACT.md §1 / §3。
 *   - 检测到 window.__TAURI__ → 走 @tauri-apps/api/core 的 invoke('wp_xxx', args)
 *   - 纯浏览器（Vite dev server）→ 走 src/mock/data.js 的同名 mock 实现
 * 两条路径对上层暴露同一组 api.wp_xxx(args) 方法，view 不感知运行在哪。
 *
 * 本文件不做任何网络请求。原型阶段 100% 本地只读。
 */

import { mockInvoke, MOCK_COMMAND_NAMES } from '../mock/data.js';

/** 运行模式：'tauri'（真实 Rust 命令层）| 'mock'（纯浏览器预览） */
export const runtime = {
  mode: 'mock',
  /** 故障演练：置 true 后下一次调用抛错，用于演示错误态 */
  failNext: false,
  /** 调用台账：给「运行台账」视图用 */
  log: [],
};

const hasTauri =
  typeof window !== 'undefined' &&
  Boolean(window.__TAURI__ || window.__TAURI_INTERNALS__);

runtime.mode = hasTauri ? 'tauri' : 'mock';

let tauriInvokePromise = null;

async function getTauriInvoke() {
  if (!tauriInvokePromise) {
    tauriInvokePromise = import('@tauri-apps/api/core').then((m) => m.invoke);
  }
  return tauriInvokePromise;
}

function record(cmd, ok, ms, note) {
  runtime.log.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    cmd,
    mode: runtime.mode,
    ok,
    ms,
    at: new Date(),
    note: note || '',
  });
  if (runtime.log.length > 60) runtime.log.length = 60;
}

async function call(cmd, args = {}) {
  const t0 = performance.now();
  try {
    if (runtime.failNext) {
      runtime.failNext = false;
      await new Promise((r) => setTimeout(r, 160));
      throw new Error('故障演练：本地服务未响应，请稍后重试');
    }
    const result =
      runtime.mode === 'tauri'
        ? await (await getTauriInvoke())(cmd, args)
        : await mockInvoke(cmd, args);
    record(cmd, true, Math.round(performance.now() - t0));
    return result;
  } catch (err) {
    record(cmd, false, Math.round(performance.now() - t0), String(err?.message || err));
    throw err;
  }
}

/**
 * 对上层暴露的统一方法集。方法名与 CONTRACT.md §1 的命令名逐字一致。
 * 每个方法都是「一个命令一个调用点」，便于两端对照。
 */
export const api = {
  wp_get_status: (args = {}) => call('wp_get_status', args),
  wp_scan_now: (args = {}) => call('wp_scan_now', args),
  wp_list_todos: (args = {}) => call('wp_list_todos', args),
  wp_update_todo: (args = {}) => call('wp_update_todo', args),
  wp_add_todo: (args = {}) => call('wp_add_todo', args),
  wp_list_topics: (args = {}) => call('wp_list_topics', args),
  wp_get_person: (args = {}) => call('wp_get_person', args),
  wp_list_persons: (args = {}) => call('wp_list_persons', args),
  wp_list_inspirations: (args = {}) => call('wp_list_inspirations', args),
  wp_archive_inspiration: (args = {}) => call('wp_archive_inspiration', args),
  wp_get_heatmap: (args = {}) => call('wp_get_heatmap', args),
  wp_search: (args = {}) => call('wp_search', args),
  wp_export: (args = {}) => call('wp_export', args),
  wp_generate_report: (args = {}) => call('wp_generate_report', args),
  wp_get_settings: (args = {}) => call('wp_get_settings', args),
  wp_update_settings: (args = {}) => call('wp_update_settings', args),
};

/** 契约里定义的全部命令名，供自检与台账展示 */
export const CONTRACT_COMMANDS = MOCK_COMMAND_NAMES;

/** 自检：api 是否覆盖了契约里的每一个命令 */
export function verifyCoverage() {
  const missing = CONTRACT_COMMANDS.filter((c) => typeof api[c] !== 'function');
  return { total: CONTRACT_COMMANDS.length, missing };
}
