/**
 * 「告诉我们聊天记录放在哪」指引页（本轮核心，取代「连接失败」死胡同）。
 *
 * 出现时机：`wx_detect` 返回 `needPathSetup=true`，
 * 或 `available=false` 但已经检测到电脑上有微信（`wxVersion` 有值）。
 *
 * 组成：
 * 1. 一句话说明：找到了电脑上的微信，但还没找到聊天记录存放在哪里；
 * 2. 五步图文（CSS 画的简洁示意 + 文字，不依赖任何图片资源）；
 * 3. 大字号输入框 + 「保存并开始读取」→ 调 `wx_set_storage_root` 再 `wx_detect`；
 * 4. 成功进下一步；失败给具体的下一步（绝不只显示「连接失败」）。
 *
 * 文案纪律：全部日常用语，禁技术术语（见 `src/lib/labels.ts` 顶部说明）。
 * 占位符与示意图里的路径一律用中性示例，不使用任何真实用户目录名。
 */

import React, { useCallback, useMemo, useState } from 'react';
import type { AppError, WxDetect } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, PATH_SETUP, PATH_SAMPLE } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { isNotLoggedInYet } from './needsPathSetup';

/** 示意图类型（与 `PATH_SETUP.steps[].figure` 一一对应） */
type FigureKind = 'app' | 'menu' | 'settings' | 'storage' | 'path';

export interface PathSetupGuideProps {
  /** 后端给的补充说明与唯一下一步（已含「设置→账号与存储→存储位置」路径提示） */
  hint?: string;
  /** 后端给的失败原因（用于挑选失败文案，不直接展示技术细节） */
  reason?: AppError;
  /** 是否显示「重新检测」按钮（引导步骤里已在外层提供时可不显示） */
  showRecheck?: boolean;
  /** 保存并重新检测成功后的回调（父组件据此进入下一步） */
  onResolved: (detect: WxDetect) => void;
  /** 保存后重新检测到的结果（父组件可同步更新外部状态） */
  onDetect?: (detect: WxDetect) => void;
}

/**
 * 把后端错误映射成「日常用语 + 具体下一步」，绝不把「连接失败」当终点。
 *
 * 与后端对齐：`NOT_FOUND` = 目录不存在；`INVALID_ARG` = 目录存在但里面没有
 * `xwechat_files`（其 `detail` 是日常用语，可直接展示）。
 */
function toGuideFailure(err: AppError): { userMessage: string; nextAction: string; detail?: string } {
  if (err.code === 'NOT_FOUND') return PATH_SETUP.failNotFound;
  if (err.code === 'INVALID_ARG') {
    // 后端保证 INVALID_ARG 的 detail 是日常用语，可直接展示
    return { ...PATH_SETUP.failNoFolder, detail: err.detail };
  }
  if (err.code === 'WX_NO_LOCAL_RECORD') return PATH_SETUP.failNoFolder;
  return PATH_SETUP.failUnknown;
}

/** 路径是否「像一串完整路径」（只做形状检查，真正校验在后端） */
function looksLikePath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 3) return false;
  // 盘符开头（Windows）或以 / 开头（其它系统），或含分隔符
  return /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('/');
}

export function PathSetupGuide({
  hint,
  reason,
  showRecheck = false,
  onResolved,
  onDetect,
}: PathSetupGuideProps): React.ReactElement {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    userMessage: string;
    nextAction: string;
    detail?: string;
  } | null>(null);
  const [success, setSuccess] = useState(false);
  const [picking, setPicking] = useState(false);

  /**
   * 引导语：优先用后端给的日常用语说明；
   * 若它与标题重复（后端只回了一句和标题一样的话），就退回内置引导语，避免同一句出现两遍。
   */
  const lead = useMemo(() => {
    const h = (hint ?? '').trim();
    if (h.length === 0) return PATH_SETUP.lead;
    const title = PATH_SETUP.title;
    if (h === title || title.includes(h) || h.includes(title)) return PATH_SETUP.lead;
    return h;
  }, [hint]);

  /** 重新检测后的分支：成功 / 位置已对但未登录 / 仍需指定位置 / 其它 */
  const applyDetect = useCallback(
    (res: WxDetect): void => {
      onDetect?.(res);
      if (res.available) {
        setSuccess(true);
        onResolved(res);
        return;
      }
      // 数据根找到了、只是微信还没登录：不是路径问题，引导登录
      if (isNotLoggedInYet(res)) {
        setFailure(PATH_SETUP.notLoggedIn);
        return;
      }
      if (res.needPathSetup === true) {
        setFailure(PATH_SETUP.failNoFolder);
        return;
      }
      setFailure(reason ? toGuideFailure(reason) : PATH_SETUP.failNoFolder);
    },
    [onDetect, onResolved, reason],
  );

  const recheck = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    try {
      applyDetect(await invokeCmd('wx_detect', {}));
    } catch (e) {
      setFailure(toGuideFailure(toAppError(e)));
    } finally {
      setBusy(false);
    }
  }, [applyDetect]);

  const save = useCallback(async () => {
    const trimmed = path.trim();
    if (trimmed.length === 0) {
      setFailure(PATH_SETUP.failEmpty);
      return;
    }
    if (!looksLikePath(trimmed)) {
      setFailure(PATH_SETUP.failShape);
      return;
    }

    setBusy(true);
    setFailure(null);
    setSuccess(false);
    try {
      await invokeCmd('wx_set_storage_root', { path: trimmed });
      // 保存成功后按约定再调一次 wx_detect 取最新形态
      applyDetect(await invokeCmd('wx_detect', {}));
    } catch (e) {
      setFailure(toGuideFailure(toAppError(e)));
    } finally {
      setBusy(false);
    }
  }, [path, applyDetect]);

  /** 清除手动指定、回到自动查找（后端约定：传空串即清除） */
  const clearManual = useCallback(async () => {
    setBusy(true);
    setFailure(null);
    setSuccess(false);
    setPath('');
    try {
      await invokeCmd('wx_set_storage_root', { path: '' });
      applyDetect(await invokeCmd('wx_detect', {}));
    } catch (e) {
      setFailure(toGuideFailure(toAppError(e)));
    } finally {
      setBusy(false);
    }
  }, [applyDetect]);

  /** 用系统选目录对话框挑位置；插件不可用时静默回退到手工粘贴 */
  const pickFolder = useCallback(async () => {
    setPicking(true);
    setFailure(null);
    try {
      const mod = await import('@tauri-apps/plugin-dialog');
      const picked = await mod.open({ directory: true, multiple: false });
      if (typeof picked === 'string' && picked.length > 0) {
        setPath(picked);
      }
    } catch {
      /* 浏览器 / 无该插件时保持输入框粘贴，不打扰成员 */
    } finally {
      setPicking(false);
    }
  }, []);

  return (
    <div className="wp-pathguide">
      <h3 className="wp-pathguide-title">{PATH_SETUP.title}</h3>
      <p className="wp-pathguide-lead">{lead}</p>

      <ol className="wp-pathguide-steps">
        {PATH_SETUP.steps.map((step, i) => (
          <li className="wp-pathguide-step" key={step.title}>
            <div className="wp-pathguide-num" aria-hidden="true">
              {i + 1}
            </div>
            <div className="wp-pathguide-text">
              <div className="wp-pathguide-step-title">{step.title}</div>
              <div className="wp-pathguide-step-detail">{step.detail}</div>
            </div>
            <PathFigure kind={step.figure} />
          </li>
        ))}
      </ol>

      <div className="wp-pathguide-form">
        <label className="wp-pathguide-label" htmlFor="wp-storage-root">
          {PATH_SETUP.inputLabel}
        </label>
        <input
          id="wp-storage-root"
          className="wp-input wp-pathguide-input"
          type="text"
          value={path}
          placeholder={PATH_SETUP.placeholder}
          spellCheck={false}
          autoComplete="off"
          aria-describedby="wp-storage-root-hint"
          onChange={(e) => {
            setPath(e.target.value);
            setFailure(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
        />
        <div className="wp-pathguide-hint" id="wp-storage-root-hint">
          {PATH_SETUP.inputHint}
        </div>

        <div className="wp-pathguide-actions">
          <button
            type="button"
            className="wp-btn wp-btn--primary wp-pathguide-save"
            onClick={() => void save()}
            disabled={busy}
          >
            {busy ? PATH_SETUP.saving : PATH_SETUP.save}
          </button>
          <button
            type="button"
            className="wp-btn wp-btn--ghost"
            onClick={() => void pickFolder()}
            disabled={busy || picking}
          >
            {PATH_SETUP.pickFolder}
          </button>
          <button
            type="button"
            className="wp-btn wp-btn--ghost"
            onClick={() => void clearManual()}
            disabled={busy}
          >
            {PATH_SETUP.clear}
          </button>
          {showRecheck ? (
            <button
              type="button"
              className="wp-btn wp-btn--ghost"
              onClick={() => void recheck()}
              disabled={busy}
            >
              {PATH_SETUP.recheck}
            </button>
          ) : null}
          <DiagnosticCopy />
        </div>

        {failure ? (
          <div className="wp-pathguide-result wp-pathguide-result--fail" role="alert">
            <div className="wp-pathguide-result-title">{failure.userMessage}</div>
            {/* 后端保证 INVALID_ARG 的 detail 是日常用语，可直接展示 */}
            {failure.detail ? (
              <div className="wp-pathguide-result-detail">{failure.detail}</div>
            ) : null}
            <div className="wp-pathguide-result-next">下一步：{failure.nextAction}</div>
          </div>
        ) : null}

        {success ? (
          <div className="wp-pathguide-result wp-pathguide-result--ok" role="status">
            <div className="wp-pathguide-result-title">{PATH_SETUP.success}</div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// CSS 示意图（纯样式绘制，无图片资源）
// ---------------------------------------------------------------------------

interface PathFigureProps {
  kind: FigureKind;
}

/** 示意一个微信窗口的通用外框 */
function FakeWindow({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="wp-fig" aria-hidden="true">
      <div className="wp-fig-bar">
        <span className="wp-fig-dot" />
        <span className="wp-fig-dot" />
        <span className="wp-fig-dot" />
      </div>
      <div className="wp-fig-body">{children}</div>
    </div>
  );
}

/** 左下角三横线按钮（示意） */
function FakeHamburger({ hot = false }: { hot?: boolean }): React.ReactElement {
  return (
    <span className={`wp-fig-ham ${hot ? 'wp-fig-hot' : ''}`}>
      <i />
      <i />
      <i />
    </span>
  );
}

/** 五步对应的示意图；每张都用红色描边标出「这一步该点哪里」 */
export function PathFigure({ kind }: PathFigureProps): React.ReactElement {
  if (kind === 'app') {
    return (
      <FakeWindow>
        <div className="wp-fig-cols">
          <div className="wp-fig-side">
            <span className="wp-fig-avatar" />
            <span className="wp-fig-avatar" />
            <span className="wp-fig-avatar" />
          </div>
          <div className="wp-fig-main">
            <span className="wp-fig-line wp-fig-line--wide" />
            <span className="wp-fig-line" />
            <span className="wp-fig-line wp-fig-line--short" />
          </div>
        </div>
      </FakeWindow>
    );
  }

  if (kind === 'menu') {
    return (
      <FakeWindow>
        <div className="wp-fig-cols">
          <div className="wp-fig-side">
            <span className="wp-fig-avatar" />
            <span className="wp-fig-avatar" />
            <FakeHamburger hot />
          </div>
          <div className="wp-fig-main">
            <span className="wp-fig-line wp-fig-line--wide" />
            <span className="wp-fig-line" />
          </div>
        </div>
      </FakeWindow>
    );
  }

  if (kind === 'settings') {
    return (
      <FakeWindow>
        <div className="wp-fig-cols">
          <div className="wp-fig-side">
            <span className="wp-fig-avatar" />
            <FakeHamburger />
          </div>
          <div className="wp-fig-main">
            <div className="wp-fig-pop">
              <span className="wp-fig-pop-item">聊天</span>
              <span className="wp-fig-pop-item wp-fig-hot">设置</span>
              <span className="wp-fig-pop-item">意见反馈</span>
            </div>
          </div>
        </div>
      </FakeWindow>
    );
  }

  if (kind === 'storage') {
    return (
      <FakeWindow>
        <div className="wp-fig-cols">
          <div className="wp-fig-side wp-fig-side--list">
            <span className="wp-fig-pop-item">通用</span>
            <span className="wp-fig-pop-item">账号与存储</span>
            <span className="wp-fig-pop-item">通知</span>
          </div>
          <div className="wp-fig-main">
            <span className="wp-fig-line wp-fig-line--wide" />
            <span className="wp-fig-line" />
          </div>
        </div>
      </FakeWindow>
    );
  }

  // kind === 'path'
  return (
    <FakeWindow>
      <div className="wp-fig-rows">
        <div className="wp-fig-row">
          <span className="wp-fig-row-label">存储位置</span>
          <span className="wp-fig-row-value wp-fig-hot">{PATH_SAMPLE}</span>
        </div>
        <div className="wp-fig-row">
          <span className="wp-fig-row-label">聊天记录</span>
          <span className="wp-fig-row-value">已开启同步</span>
        </div>
      </div>
    </FakeWindow>
  );
}
