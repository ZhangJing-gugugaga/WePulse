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
import './skins/checkSkin.css';
import { ChatDraftDialog } from './ChatDraftDialog';
import { StoreProvider } from './state/store';
import { listenEvent } from './ipc/events';
import type { IslandView, LockState } from './ipc/contract';
import { USE_MOCK, invokeCmd } from './ipc/client';
import { PanelWindow } from './island/PanelWindow';
import { IslandShell } from './island/IslandShell';
import { SettingsShell } from './settings/SettingsShell';
import { WindowBar } from './components/WindowBar';
import { NoteApp } from './note/NoteApp';

const Unlock = React.lazy(()=>import('./library/Security').then(m=>({default:m.Unlock})));
const Library = React.lazy(() => import('./library/Library'));

export type WinKind = 'library' | 'island' | 'panel' | 'settings' | 'note' | 'history';

export function readWinKind(): WinKind {
  if (typeof window === 'undefined') return 'island';
  const params = new URLSearchParams(window.location.search);
  const win = params.get('win');
  if (USE_MOCK && ['panel', 'articles'].includes(params.get('mock') ?? '') && !win) return 'panel';
  if (win === 'library' || win === 'panel' || win === 'settings' || win === 'note' || win === 'history') return win;
  return 'island';
}

export function readQuery(key: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(key);
}

async function loadStyles(win: WinKind): Promise<void> {
  document.documentElement.dataset.win = win;
  if (win === 'library') {
    await import('./skins/controlsSkin.css');
    await import('./skins/liquidGlass.css');
    await import('./skins/ritual.css');
    return;
  }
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
  const [profile,setProfile]=useState(0);
  useEffect(()=>listenEvent('wp://account-changed',()=>setProfile(n=>n+1)),[]);
  // 布局变更可能仍在传送。让窗口持有订阅，切换账号时只交接当前清单的接收函数。
  const onIslandView = React.useRef<((view: IslandView) => void) | null>(null);
  useEffect(() => {
    if (win === 'island' || win === 'panel') {
      return listenEvent('wp://island-view', view => onIslandView.current?.(view));
    }
  }, [win]);
  const [lock,setLock]=useState<LockState>();
  useEffect(()=>{
    let cancelled=false, revision=0, timer:number|undefined;
    const dispose=listenEvent('wp://lock-changed',value=>{window.clearTimeout(timer);revision++;setLock(value);});
    const check=()=>{
      window.clearTimeout(timer);
      const current=++revision;
      void invokeCmd('app_lock',{action:'status'}).then(status=>{
        if(cancelled||current!==revision)return;
        if(status.initializing){timer=window.setTimeout(check,200);return;}
        setLock(status);
      }).catch(()=>{if(!cancelled&&current===revision)timer=window.setTimeout(check,1500);});
    };
    check();
    window.addEventListener('focus',check);
    return ()=>{cancelled=true;dispose();window.removeEventListener('focus',check);window.clearTimeout(timer);};
  },[]);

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

  if (!ready||!lock) return null;
  if(lock.locked) return win==='library'?<React.Suspense fallback={null}><Unlock hello={lock.hello} onChange={setLock}/></React.Suspense>:null;
  if (win === 'library') return <React.Suspense fallback={null}><Library key={profile} /></React.Suspense>;

  if (win === 'settings' || win === 'history') {
    return (
      <>
        <LiquidGlassRuntime />
        <WindowBar title={win==='history'?'聊天原话':'设置'}/>
        <StoreProvider key={profile} subscribe={false}>
          <ChatDraftDialog />
          <SettingsShell initialSection={win === 'history' ? 'history' : readQuery('section')} />
        </StoreProvider>
      </>
    );
  }
  if (win === 'note') {
    return (
      <>
        <LiquidGlassRuntime />
        <StoreProvider key={profile} subscribe={false}>
          <NoteApp todoId={readQuery('todoId') ?? ''} />
        </StoreProvider>
      </>
    );
  }
  return (
    <>
      <LiquidGlassRuntime />
      <StoreProvider key={profile} islandViewRef={onIslandView}>
        {win === 'panel' ? <><PanelWindow /><ChatDraftDialog /></> : <IslandShell />}
      </StoreProvider>
    </>
  );
}
