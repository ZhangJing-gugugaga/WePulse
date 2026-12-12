/**
 * 设置 · 桌面显示：灵动岛 / 仅托盘、位置、锁定、减少动效。
 */

import React, { useState } from 'react';
import type { Anchor, ConfigView, DisplayMode } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError } from '../../lib/labels';

export interface DesktopDisplayProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

const ANCHOR_LABEL: Record<Anchor, string> = {
  top: '屏幕顶部',
  bottom: '屏幕底部',
  left: '屏幕左侧',
  right: '屏幕右侧',
};

export function DesktopDisplay({ cfg, onChanged }: DesktopDisplayProps): React.ReactElement {
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');
  const d = cfg.display;

  const patch = async (p: Partial<ConfigView['display']>): Promise<void> => {
    try {
      await invokeCmd('cfg_patch', { patch: { display: p } });
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const setMode = async (mode: DisplayMode): Promise<void> => {
    try {
      await patch({ mode });
      setTip(mode === 'trayOnly' ? '已切换为仅托盘模式，清单仍可从托盘打开' : '已切换为灵动岛');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">桌面显示</h2>
      {error ? <div className="wp-error">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">显示方式</div>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'island'}
            onChange={() => void setMode('island')}
          />
          <span>灵动岛（贴在屏幕边缘，随手展开）</span>
        </label>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'trayOnly'}
            onChange={() => void setMode('trayOnly')}
          />
          <span>仅托盘（桌面上不显示浮层，清单从托盘打开）</span>
        </label>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">位置</div>
        <p className="wp-card-note">也可以直接把灵动岛拖到屏幕边缘，它会自动贴边。</p>
        <label className="wp-field">
          <span className="wp-field-label">贴边方向</span>
          <select
            className="wp-input"
            value={d.anchor}
            onChange={(e) => void patch({ anchor: e.target.value as Anchor })}
          >
            {(Object.keys(ANCHOR_LABEL) as Anchor[]).map((a) => (
              <option key={a} value={a}>
                {ANCHOR_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="wp-field">
          <span className="wp-field-label">沿边偏移（逻辑像素）</span>
          <input
            className="wp-input"
            type="number"
            value={d.offset}
            onChange={(e) => void patch({ offset: Number(e.target.value) || 0 })}
          />
        </label>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">展开与动效</div>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={d.pinned}
            onChange={(e) =>
              void invokeCmd('island_set_pinned', { pinned: e.target.checked })
                .then(() => patch({ pinned: e.target.checked }))
                .catch((err: unknown) => setError(toAppError(err).userMessage))
            }
          />
          <span>默认锁定展开（切去微信对照原话时不收起）</span>
        </label>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={d.reduceMotion}
            onChange={(e) => void patch({ reduceMotion: e.target.checked })}
          />
          <span>减少动态效果（展开与收起改为直接切换）</span>
        </label>
        <label className="wp-switch">
          <input type="checkbox" checked={d.protect ?? false} onChange={e => void patch({protect: e.target.checked})} />
          <span>请求 Windows 隐藏截图和录屏中的清单、便签与设置</span>
        </label>
        <p className="wp-card-note">保护效果取决于系统和采集方式。共享敏感内容前，请先测试或切到仅托盘并关闭便签。</p>
        <p className="wp-card-note">
          全屏看视频或放映时会自动让位隐藏；普通窗口最大化时保持可见。
        </p>
      </div>
    </section>
  );
}
