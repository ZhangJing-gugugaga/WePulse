/**
 * 设置 · 桌面显示：灵动岛 / 仅托盘、位置、减少动效。
 */

import React, { useState } from 'react';
import type { Anchor, ConfigView } from '../../ipc/contract';
import { AppearanceSettings } from '../../skins/AppearanceSettings';
import { StartupPreference } from './StartupPreference';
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
  const [savingOffset, setSavingOffset] = useState(false);
  const d = cfg.display;

  const patch = async (p: Partial<ConfigView['display']>): Promise<void> => {
    setError('');
    setTip('');
    try {
      await invokeCmd('cfg_patch', { patch: { display: p } });
      await onChanged();
      if (p.mode) setTip(p.mode === 'trayOnly' ? '已切换为仅托盘，右键托盘图标即可找回清单。' : '已切换为灵动岛。');
      else if (p.offset !== undefined) setTip('偏移位置已保存。');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">桌面显示</h2>
      <AppearanceSettings reduce={d.reduceMotion} />
      {error ? <div className="wp-error" role="alert">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral" role="status">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">显示方式</div>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'island'}
            onChange={() => void patch({mode: 'island'})}
          />
          <span>灵动岛 · 悬停临时预览，点击打开清单</span>
        </label>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'trayOnly'}
            onChange={() => void patch({mode: 'trayOnly'})}
          />
          <span>仅托盘 · 隐藏灵动岛，清单从托盘打开</span>
        </label>
      </div>

      <StartupPreference />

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
          <span className="wp-field-label">距屏幕中点的偏移（像素）</span>
          <input
            className="wp-input"
            type="number"
            disabled={savingOffset}
            min={-2000}
            max={2000}
            key={d.offset}
            defaultValue={d.offset}
            onBlur={e => {
              const value = e.target.valueAsNumber;
              if (!Number.isInteger(value) || Math.abs(value) > 2000) {
                e.target.value = String(d.offset);
                setError('请输入 −2000 至 2000 之间的整数，已保留原位置。');
              } else if (value !== d.offset) {
                setSavingOffset(true);
                void patch({ offset: value }).finally(() => setSavingOffset(false));
              }
            }}
          />
          <span className="wp-field-hint">0 表示居中。正数向右或向下，负数向左或向上。</span>
        </label>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">独立清单</div>
        <p className="wp-card-note">首次在左上角打开。拖动清单或调整大小后，下次会恢复上次的布局。切换应用时保持展开，点收起回到灵动岛或托盘。</p>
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
        <p className="wp-card-note">保护效果取决于系统和采集方式；若当前环境未能生效，清单仍照常显示并温和提示，不会锁死界面。共享敏感内容前请留意屏幕预览。</p>
        <p className="wp-card-note">
          全屏看视频或放映时会自动让位隐藏；普通窗口最大化时保持可见。
        </p>
      </div>
    </section>
  );
}
