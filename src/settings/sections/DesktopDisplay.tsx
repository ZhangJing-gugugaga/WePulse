/**
 * 设置 · 外观与皮肤：皮肤定制 + 灵动岛摆放 + 清单与窗口偏好。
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
      if (p.mode) setTip(p.mode === 'trayOnly' ? '已隐藏灵动岛。右键任务栏托盘图标可随时打开清单。' : '已开启灵动岛。');
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">外观与皮肤</h2>
      <p className="wp-section-sub">选一套喜欢的材质，从灵动岛、待办清单到设置页都会一起换。</p>
      <AppearanceSettings reduce={d.reduceMotion} />
      {error ? <div className="wp-error" role="alert">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral" role="status">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">灵动岛放在哪</div>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'island'}
            onChange={() => void patch({mode: 'island'})}
          />
          <span>显示灵动岛（悬停看一眼，点一下打开清单）</span>
        </label>
        <label className="wp-radio">
          <input
            type="radio"
            name="wp-display-mode"
            checked={d.mode === 'trayOnly'}
            onChange={() => void patch({mode: 'trayOnly'})}
          />
          <span>只藏在任务栏托盘（桌面更干净，右键托盘打开清单）</span>
        </label>
        <div className="wp-form-row wp-anchor-row">
          <label className="wp-field">
            <span className="wp-field-label">贴在哪条边</span>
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
            <span className="wp-field-label">沿边微调（可不填）</span>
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
                  setError('微调请输入 −2000 至 2000 之间的整数，已保留原位置。');
                } else if (value !== d.offset) {
                  setSavingOffset(true);
                  void patch({ offset: value }).finally(() => setSavingOffset(false));
                }
              }}
            />
          </label>
        </div>
        <p className="wp-card-note">也可以直接拖动灵动岛到屏幕边缘，松手会自动贴边。微调 0 表示居中。</p>
      </div>

      <StartupPreference />

      <div className="wp-card">
        <div className="wp-card-title">清单与隐私小开关</div>
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={d.reduceMotion}
            onChange={(e) => void patch({ reduceMotion: e.target.checked })}
          />
          <span>减少动画效果（不喜欢动效或看着晕时开启）</span>
        </label>
        <label className="wp-switch">
          <input type="checkbox" checked={d.protect ?? false} onChange={e => void patch({protect: e.target.checked})} />
          <span>分享屏幕或录屏时，尽量不让对方看到清单与便签</span>
        </label>
        <p className="wp-card-note">开会共享屏幕前建议开启；不同录屏软件效果略有差异，共享前扫一眼预览最稳妥。全屏看视频时清单会自动让开。</p>
      </div>
    </section>
  );
}
