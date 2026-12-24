/**
 * 四态路由：`?win=island|panel|settings|note`。
 *
 * - island：灵动岛（T04）
 * - settings：设置与首次引导（T05）
 * - note：单条 Pin 便签（T05）
 *
 * 样式按窗口动态引入：灵动岛只加载 island.css，设置与便签只加载 settings.css，
 * 两份文件里的同名组件类（按钮、标签、输入框）因此不会互相覆盖。
 * 等样式就绪后再渲染，避免首屏闪烁。
 */

import React, { useEffect, useState } from 'react';
import { usePaint } from './skins/appearance';
import { useLiquidGlassController } from './skins/useLiquidGlass';
import './skins/skins.css';
import { ChatDraftDialog } from './ChatDraftDialog';
import { StoreProvider } from './state/store';
import { USE_MOCK } from './ipc/client';
import { PanelWindow } from './island/PanelWindow';
import { IslandShell } from './island/IslandShell';
import { SettingsShell } from './settings/SettingsShell';
import { NoteApp } from './note/NoteApp';

export type WinKind = 'island' | 'panel' | 'settings' | 'note' | 'history';

export function readWinKind(): WinKind {
  if (typeof window === 'undefined') return 'island';
  const params = new URLSearchParams(window.location.search);
  const win = params.get('win');
  if (USE_MOCK && ['panel', 'articles'].includes(params.get('mock') ?? '') && !win) return 'panel';
  if (win === 'panel' || win === 'settings' || win === 'note' || win === 'history') return win;
  return 'island';
}

export function readQuery(key: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(key);
}

async function loadStyles(win: WinKind): Promise<void> {
  document.documentElement.dataset.win = win;
  if (win === 'island' || win === 'panel') {
    await import('./styles/island.css');
  } else {
    await import('./styles/settings.css');
  }
  // 精修布局与全维度皮肤主题必须晚于窗口基础样式插入 <head>，防止被后加载的基础样式覆盖
  await import('./skins/layoutRefine.css');
  await import('./skins/skinThemes.css');
  await import('./skins/liquidGlass.css');
  await import('./skins/controlsSkin.css');
  await import('./skins/ritual.css');
}

function LiquidGlassRuntime(): null {
  useLiquidGlassController();
  return null;
}

export function AppRouter(): React.ReactElement | null {
  const [win] = useState<WinKind>(() => readWinKind());
  usePaint(win);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (USE_MOCK) {
      void import('./skins/mockWallpaper').then((m) => {
        if (!cancelled) m.applyMockWallpaper();
      });
    }
    void loadStyles(win)
      .catch(() => {
        /* 样式加载失败时仍渲染，界面退化为无样式但可用 */
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [win]);

  if (!ready) return null;

  if (win === 'settings' || win === 'history') {
    return (
      <>
        <LiquidGlassRuntime />
        <StoreProvider subscribe={false}>
          {win === 'settings' && <ChatDraftDialog />}
          <SettingsShell initialSection={win === 'history' ? 'history' : readQuery('section')} />
        </StoreProvider>
      </>
    );
  }
  if (win === 'note') {
    return (
      <>
        <LiquidGlassRuntime />
        <StoreProvider subscribe={false}>
          <NoteApp todoId={readQuery('todoId') ?? ''} />
        </StoreProvider>
      </>
    );
  }
  return (
    <>
      <LiquidGlassRuntime />
      <StoreProvider>
        {win === 'panel' ? <><PanelWindow /><ChatDraftDialog /></> : <IslandShell />}
      </StoreProvider>
    </>
  );
}
