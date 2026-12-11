/**
 * IPC 调用封装：超时、错误归一为 `AppError`、开发期日志。
 *
 * - `VITE_USE_MOCK=1` 时走 `src/ipc/mock.ts` 的内存实现（契约同构），否则走 Tauri `invoke`。
 * - `VITE_USE_MOCK` 由 `vite.config.ts` 的 `define` 按 `--mode mock` 注入，
 *   因此这里必须使用**静态属性访问**（`import.meta.env.VITE_USE_MOCK`），
 *   动态下标访问不会被 `define` 替换。
 * - 组件层只允许使用本文件导出的 `invokeCmd` / `tryInvoke`，不允许直接调用 `invoke`。
 */

import type { AppError, CommandArgs, CommandName, CommandResult } from './contract';
import { toAppError } from '../lib/labels';

/** 是否使用内存 mock 后端 */
export const USE_MOCK: boolean = import.meta.env.VITE_USE_MOCK === '1';

/** 默认超时（毫秒）。读取类命令会立即返回 runId，不受此影响。 */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** 开发期日志开关：非生产构建默认打开 */
const DEBUG: boolean = import.meta.env.PROD !== true;

class IpcTimeoutError extends Error {
  constructor(cmd: string, ms: number) {
    super(`命令 ${cmd} 超过 ${ms} 毫秒没有返回`);
    this.name = 'IpcTimeoutError';
  }
}

function withTimeout<T>(p: Promise<T>, cmd: string, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new IpcTimeoutError(cmd, ms)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function rawInvoke<K extends CommandName>(
  cmd: K,
  args: CommandArgs<K>,
): Promise<CommandResult<K>> {
  if (USE_MOCK) {
    const mod = await import('./mock');
    return mod.mockInvoke(cmd, args) as Promise<CommandResult<K>>;
  }
  const mod = await import('@tauri-apps/api/core');
  // `InvokeArgs` 要求索引签名，这里做一次安全收窄（运行期值不变）
  return mod.invoke(cmd, args as unknown as Record<string, unknown>) as Promise<CommandResult<K>>;
}

/**
 * 调用一条命令。失败时抛出 `AppError`（已归一，界面可直接展示 userMessage / nextAction）。
 */
export async function invokeCmd<K extends CommandName>(
  cmd: K,
  args: CommandArgs<K>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<CommandResult<K>> {
  const started = Date.now();
  try {
    const result = await withTimeout(rawInvoke(cmd, args), cmd, timeoutMs);
    if (DEBUG) {
      // eslint-disable-next-line no-console
      console.debug(`[ipc] ${cmd} ok ${Date.now() - started}ms`);
    }
    return result;
  } catch (e) {
    const err: AppError = toAppError(e);
    if (DEBUG) {
      // eslint-disable-next-line no-console
      console.warn(`[ipc] ${cmd} fail ${Date.now() - started}ms`, err.code, err.detail ?? '');
    }
    throw err;
  }
}

/** 把一次调用包装成「不抛错」的结果，供 UI 做分支处理 */
export async function tryInvoke<K extends CommandName>(
  cmd: K,
  args: CommandArgs<K>,
): Promise<{ ok: true; data: CommandResult<K> } | { ok: false; error: AppError }> {
  try {
    const data = await invokeCmd(cmd, args);
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: toAppError(e) };
  }
}
