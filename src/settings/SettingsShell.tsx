import { settingsEntry } from '../island/onboardingLogic';
import { ArticlesView } from '../components/ArticlesView';
/**
 * 设置外壳：首次引导（五步）与日常设置（按用户心智组织的日常分组 + 关于与更新）。
 *
 * - 不出现面向开发者的「高级设置 / 自定义更新地址 / 本机文件校验」。
 * - 引导步骤持久化在 `cfg.onboardStep`，中途关闭后从未完成的那一步继续。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Bucket, ConfigView } from '../ipc/contract';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Activity, ArrowDownCircle, Bell, Check, ChevronRight, History, KeyRound, ListChecks, MessageCircle, Palette, ShieldCheck, UserRound } from 'lucide-react';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { useStore } from '../state/store';
import { listenEvent } from '../ipc/events';
import { EVT } from '../ipc/contract';
import { toAppError, ONBOARD_TITLES } from '../lib/labels';
import { StepExample } from './onboarding/StepExample';
import { StepWeChat } from './onboarding/StepWeChat';
import { StepKey } from './onboarding/StepKey';
import { StepGroups } from './onboarding/StepGroups';
import { StepDone } from './onboarding/StepDone';
import { WeChatRead } from './sections/WeChatRead';
import { KeyUsage } from './sections/KeyUsage';
import { IdentityRules } from './sections/IdentityRules';
import { Reminders } from './sections/Reminders';
import { DesktopDisplay } from './sections/DesktopDisplay';
import { PrivacyBackup } from './sections/PrivacyBackup';
import { AboutUpdate } from './sections/AboutUpdate';
import { MessageBrowser } from '../components/MessageBrowser';
import { DiagnosticCopy } from '../components/DiagnosticCopy';

type SectionId =
  | 'wechat'
  | 'key'
  | 'identity'
  | 'reminders'
  | 'display'
  | 'privacy'
  | 'history'
  | 'about';

const SECTIONS: { id: SectionId; label: string; icon: typeof Activity }[] = [
  { id: 'display', label: '外观与皮肤', icon: Palette },
  { id: 'wechat', label: '微信与群聊', icon: MessageCircle },
  { id: 'key', label: 'AI 与密钥', icon: KeyRound },
  { id: 'reminders', label: '提醒', icon: Bell },
  { id: 'identity', label: '昵称与规则', icon: UserRound },
  { id: 'privacy', label: '隐私与备份', icon: ShieldCheck },
  { id: 'history', label: '历史与文章', icon: History },
];

function resolveSection(input?: string | null): SectionId {
  if (input === 'advanced' || input === 'about') return 'about';
  if (SECTIONS.some((s) => s.id === input)) return input as SectionId;
  return 'display';
}

export interface SettingsShellProps {
  /** URL 上的 section 参数（托盘可直接定位） */
  initialSection?: string | null;
}

function SettingsFeedback({ onOpen }: { onOpen: () => void }) {
  const { state: { banner }, dispatch } = useStore();
  useEffect(() => {
    if (!banner) return;
    const timer = window.setTimeout(() => dispatch({ type: 'setBanner', banner: null }), 4500);
    return () => window.clearTimeout(timer);
  }, [banner, dispatch]);

  if (!banner) return null;
  return (
    <div className="wp-settings-feedback" role="status">
      {banner.tone === 'neutral' && <Check aria-hidden="true" size={16} />}
      <span>{banner.text} {banner.nextAction}</span>
      {banner.tone === 'neutral' && <button type="button" className="wp-btn wp-btn--ghost" onClick={() => {
        dispatch({ type: 'setBanner', banner: null });
        onOpen();
      }}>打开清单</button>}
    </div>
  );
}

export function SettingsShell({ initialSection }: SettingsShellProps): React.ReactElement {
  const [cfg, setCfg] = useState<ConfigView | null>(null);
  const [articles, setArticles] = useState(false);
  const [section, setSection] = useState<SectionId>(() => resolveSection(initialSection));
  const [error, setError] = useState('');
  const [appVersion, setAppVersion] = useState('');
  const [mode, setMode] = useState<'loading' | 'onboard' | 'settings'>('loading');
  const latestLoad = useRef(0);

  const loadCfg = useCallback(async () => {
    const id = ++latestLoad.current;
    setError('');
    try {
      const res = await invokeCmd('cfg_get', {});
      if (id !== latestLoad.current) return;
      setCfg(res);
      setMode(current => settingsEntry(current, res, initialSection).mode);
    } catch (e) {
      if (id === latestLoad.current) setError(toAppError(e).userMessage);
    }
  }, [initialSection]);

  // 宿主根据当前 URL 判断是否需要跳转，手动切页也要同步路由。
  useEffect(() => {
    if (mode === 'loading') return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('win') !== 'settings') return;
    if (mode === 'settings') url.searchParams.set('section', section);
    else url.searchParams.delete('section');
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [section, mode]);

  useEffect(() => {
    void loadCfg();
    void invokeCmd('app_info', {}).then((info) => setAppVersion(info.version)).catch(() => {});
    const refresh = () => void loadCfg();
    window.addEventListener('focus', refresh);
    return () => { latestLoad.current++; window.removeEventListener('focus', refresh); };
  }, [loadCfg]);

  useEffect(() => {
    if (initialSection) setSection(resolveSection(initialSection));
  }, [initialSection]);

  useEffect(() => {
    return listenEvent(EVT.onboardStep, () => {
      void loadCfg();
    });
  }, [loadCfg]);

  const setStep = async (step: number): Promise<void> => {
    setError('');
    try {
      const res = await invokeCmd('cfg_patch', { patch: { onboardStep: step } });
      setCfg(res);
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const showList = async (completed = false, bucket?: Bucket) => {
    try {
      if (!completed && !cfg?.onboardDone && !cfg?.localList) {
        setCfg(await invokeCmd('cfg_patch', {patch: {localList: true}}));
      }
      await invokeCmd('island_show_panel', bucket ? { bucket } : {});
      if (USE_MOCK) return;
      setMode('settings');
      await getCurrentWindow().hide();
    } catch (e) { setError(toAppError(e).userMessage); }
  };

  if (mode === 'loading'  || !cfg) {
    return (
      <div className="wp-settings">
        <div className="wp-settings-loading">{error || '正在打开设置…'}
          {error && <div className="wp-card-actions">
            <button type="button" className="wp-btn wp-btn--primary" onClick={() => void loadCfg()}>重新加载</button>
            <DiagnosticCopy />
          </div>}
        </div>
      </div>
    );
  }

  if (mode === 'onboard') {
    const step = Math.min(Math.max(cfg.onboardStep, 0), 4,
      !cfg.privacy.wxRiskAccepted ? 1 : !cfg.privacy.modelNoticeAccepted || cfg.advanced.keySource === 'none' ? 2 : 4);
    return (
      <div className="wp-settings wp-settings--onboard">
        <SettingsFeedback onOpen={() => void showList()} />
        <header className="wp-onboard-head">
          <div className="wp-onboard-title"><Activity aria-hidden="true" size={21}/> WePulse</div>
          <ol className="wp-onboard-steps">
            {ONBOARD_TITLES.map((title, i) => (
              <li
                key={title}
                className={[
                  'wp-onboard-step',
                  i === step ? 'wp-onboard-step--active' : '',
                  i < step ? 'wp-onboard-step--done' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <button type="button" className="wp-onboard-step-btn" aria-current={i === step ? 'step' : undefined} disabled={i >= step} onClick={() => void setStep(i)}>
                  <span className="wp-onboard-step-num">{i < step ? <Check aria-hidden="true" size={14}/> : i + 1}</span>
                  <span>{title}</span>
                </button>
              </li>
            ))}
          </ol>
        </header>

        <main className="wp-onboard-body" key={step}>
          {error && <div className="wp-error">{error}</div>}
          {step === 0 ? <StepExample onNext={() => void setStep(1)} /> : null}
          {step === 1 ? (
            <StepWeChat
              riskAccepted={cfg.privacy.wxRiskAccepted}
              onAcceptRisk={async (accepted) => {
                setError('');
                try {
                  setCfg(await invokeCmd('cfg_patch', { patch: { privacy: { wxRiskAccepted: accepted } } }));
                } catch (e) { setError(toAppError(e).userMessage); }
              }}
              onNext={() => void setStep(2)}
              onBack={() => void setStep(0)}
            />
          ) : null}
          {step === 2 ? <StepKey key={JSON.stringify([cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol])} cfg={cfg} onChanged={loadCfg} keySource={cfg.advanced.keySource ?? 'none'} onNext={() => {
            void invokeCmd('cfg_patch', {patch: {privacy: {modelNoticeAccepted: true}, onboardStep: 3}})
              .then(setCfg).catch(e => setError(toAppError(e).userMessage));
          }} onBack={() => void setStep(1)} /> : null}
          {step === 3 ? (
            <StepGroups
              groups={cfg.groups}
              firstDays={cfg.read.firstDays}
              myAliases={cfg.identity.myAliases}
              onNext={async (myAliases, firstDays) => {
                setCfg(await invokeCmd('cfg_patch', { patch: { identity: { myAliases }, read: { firstDays }, onboardStep: 4 } }));
              }}
              onBack={() => void setStep(2)}
            />
          ) : null}
          {step === 4 ? (
            <StepDone
              firstDays={cfg.read.firstDays}
              groups={cfg.groups}
              onBack={() => void setStep(3)}
              onFinish={(bucket) => {
                void (async () => {
                  try {
                    const res = await invokeCmd('cfg_patch', {
                      patch: { onboardStep: 5, onboardDone: true, localList: false },
                    });
                    setCfg(res);
                    setMode('settings');
                    await showList(true, bucket);
                  } catch (e) {
                    setError(toAppError(e).userMessage);
                  }
                })();
              }}
            />
          ) : null}
        </main>

        <footer className="wp-onboard-foot">
          <div className="wp-onboard-foot-left">{step !== 1 && <DiagnosticCopy />}</div>
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => setMode('settings')}>所有设置</button>
          <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void showList()}>
            先手动记待办
          </button>
        </footer>
      </div>
    );
  }

  return (
    <div className="wp-settings">
      <SettingsFeedback onOpen={() => void showList()} />
      <nav className="wp-settings-nav" aria-label="设置导航">
        <div className="wp-settings-brand"><Activity aria-hidden="true" size={20}/> WePulse</div>
        <button type="button" className="wp-open-list-btn" onClick={() => void showList(!!cfg.onboardDone)}>
          <ListChecks aria-hidden="true" size={16}/><span>打开待办清单</span>
        </button>
        {settingsEntry(mode, cfg, initialSection).resume && (
          <button type="button" className="wp-nav-item wp-nav-resume" onClick={() => setMode('onboard')}>
            <span>继续首次引导</span><ChevronRight aria-hidden="true" size={14} />
          </button>
        )}
        <div className="wp-nav-divider" role="separator" />
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`wp-nav-item ${section === s.id ? 'wp-nav-item--active' : ''}`}
            aria-current={section === s.id ? 'page' : undefined}
            onClick={() => setSection(s.id)}
          >
            <s.icon aria-hidden="true" size={16}/>{s.label}
          </button>
        ))}
        <div className="wp-settings-nav-foot">
          <button
            type="button"
            className={`wp-nav-version ${section === 'about' ? 'is-active' : ''}`}
            onClick={() => setSection('about')}
            title="查看版本并检查更新"
          >
            <ArrowDownCircle aria-hidden="true" size={14} />
            <span>{appVersion ? `v${appVersion.replace(/-.*$/, '')}` : '版本'} · 关于与更新</span>
          </button>
        </div>
      </nav>

      <main className="wp-settings-main" key={section}>
        {error && <div className="wp-error" role="alert">{error}</div>}
        {section === 'wechat' ? <WeChatRead cfg={cfg} onChanged={loadCfg}
          onAuthorize={() => cfg.onboardDone ? setSection('privacy') : setMode('onboard')}
          onUsage={() => setSection('key')} /> : null}
        {section === 'key' ? <KeyUsage key={JSON.stringify([cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol])} cfg={cfg} onChanged={loadCfg} onPrivacy={() => setSection('privacy')} /> : null}
        {section === 'identity' ? <IdentityRules cfg={cfg} onChanged={loadCfg} /> : null}
        {section === 'reminders' ? <Reminders cfg={cfg} onChanged={loadCfg} /> : null}
        {section === 'display' ? <DesktopDisplay cfg={cfg} onChanged={loadCfg} /> : null}
        {section === 'privacy' ? <PrivacyBackup cfg={cfg} onChanged={loadCfg} /> : null}
        {section === 'history' ? (
          <section className="wp-section">
            <h2 className="wp-section-title">历史与文章</h2>
            <p className="wp-section-sub">查找已同步的群聊和私聊，核对可能还在等回复的消息。</p>
            <div className="wp-segmented" role="group" aria-label="历史类型">
              <button type="button" aria-pressed={!articles} onClick={() => setArticles(false)}>聊天原话</button>
              <button type="button" aria-pressed={articles} onClick={() => setArticles(true)}>公众号文章</button>
            </div>
            {!articles && <button type="button" className="wp-btn wp-btn--ghost wp-history-import"
              onClick={() => window.dispatchEvent(new Event('wepulse:paste-chat'))}>导入聊天记录</button>}
            {articles ? <ArticlesView /> : <MessageBrowser key={cfg.account?.maskedId} groups={cfg.groups} />}
          </section>
        ) : null}
        {section === 'about' ? <AboutUpdate cfg={cfg} onChanged={loadCfg} /> : null}
      </main>
    </div>
  );
}
