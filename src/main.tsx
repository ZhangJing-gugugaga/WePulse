/**
 * 挂载入口：`?win=island|settings|note` 路由 + 全局错误边界。
 *
 * 只静态引入「变量 + 基础」两份样式；窗口样式（island.css / settings.css）
 * 由 `router.tsx` 按窗口动态引入，避免两份文件里的同名组件类互相覆盖。
 */

import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './styles/tokens.css';
import './styles/base.css';
import './styles/articles.css';

import { AppRouter } from './router';
import { USE_MOCK } from './ipc/client';

if (USE_MOCK) {
  document.documentElement.dataset.mock = '1';
}

interface BoundaryState {
  message: string;
}

/** 全局错误边界：出错时给一句日常用语，而不是白屏。 */
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, BoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { message: '' };
  }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    const message =
      error instanceof Error && error.message ? error.message : '出了点问题，暂时没能显示出来';
    return { message };
  }

  override componentDidCatch(error: unknown): void {
    // eslint-disable-next-line no-console
    console.error('[wepulse] 界面出错', error);
  }

  override render(): React.ReactNode {
    if (this.state.message) {
      return (
        <div className="wp-fatal">
          <div className="wp-fatal-title">出了点问题，暂时没能显示出来</div>
          <div className="wp-fatal-sub">下一步：复制诊断信息发给管理员</div>
          <button
            type="button"
            className="wp-btn wp-btn--ghost"
            onClick={() => window.location.reload()}
          >
            重新打开
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const container = document.getElementById('root');
if (container === null) {
  throw new Error('挂载点 #root 不存在：index.html 被意外修改');
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <AppRouter />
    </ErrorBoundary>
  </StrictMode>,
);
