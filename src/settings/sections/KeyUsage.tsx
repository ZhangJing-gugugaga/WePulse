import { ServiceConfigCard } from './ServiceConfigCard';
/**
 * 设置 · AI 与密钥：选服务商 → 粘贴密钥测试 → 用量保护。
 *
 * - 明确告诉用户协议、完整请求地址和领密钥的方式。
 * - 只展示本机估算消耗，不冒充服务商真实余额。
 * - 密钥值只在输入框里存在：不回显、不写本地存储、不进地址栏。
 */

import React, { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import type { ConfigView, KeySource, TestResult } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { KEY_SOURCE_TEXT, KEY_TEST_TEXT, toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { callLimit, usageWarning, canTestService, verificationRequest } from './serviceSettings';
import { requestUrl, matchPreset, PROTOCOLS } from './servicePresets';
import { EVT } from '../../ipc/contract';
import { listenEvent } from '../../ipc/events';

export interface KeyUsageProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
  onPrivacy: () => void;
}

function yuan(micro: number): string {
  return (micro / 1_000_000).toFixed(2);
}

export function KeyUsage({ cfg, onChanged, onPrivacy }: KeyUsageProps): React.ReactElement {
  const [secret, setSecret] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [capMessage, setCapMessage] = useState('');
  const [savingCap, setSavingCap] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [dirty, setDirty] = useState(false);
  const version = useRef(0);
  const keySource: KeySource = cfg.advanced.keySource ?? 'none';
  const fromEnv = keySource === 'env';
  const sourceText = KEY_SOURCE_TEXT[keySource];
  const preset = matchPreset(cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol);

  useEffect(() => {
    const id = ++version.current;
    setSecret('');
    setError('');
    setResult(null);
    setConfirmClear(false);
    setDirty(false);
    void invokeCmd('key_status', {})
      .then((s) => {
        if (id === version.current && s.present && s.lastResult) setResult(s.lastResult);
      })
      .catch(() => {
        if (id === version.current) setError('暂时没能核实上一次的测试结果，请重新测试一次。');
      });
    return () => { version.current++; };
  }, [cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol]);

  useEffect(() => listenEvent(EVT.usageChanged, () => void onChanged()), [onChanged]);

  const saveLimits = async (form: HTMLFormElement) => {
    const values = new FormData(form);
    const capDailyCalls = callLimit(String(values.get('daily')));
    const capMonthlyCalls = callLimit(String(values.get('monthly')));
    if (capDailyCalls === null || capMonthlyCalls === null) {
      setCapMessage('请填写非负整数；填 0 表示不设上限。');
      return;
    }
    setSavingCap(true);
    setCapMessage('');
    try {
      await invokeCmd('cfg_patch', { patch: { usage: { capDailyCalls, capMonthlyCalls } } });
      await onChanged();
      setCapMessage('花费保护上限已保存。');
    } catch (e) { setCapMessage(toAppError(e).userMessage); }
    finally { setSavingCap(false); }
  };

  const test = async (): Promise<void> => {
    if (!canTestService(dirty, busy, secret)) return;
    version.current++;
    setResult(null);
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('key_test_and_save', verificationRequest(cfg.advanced, secret), 25_000);
      setResult(res);
      if (res.ok) setSecret('');
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const clear = async (): Promise<void> => {
    version.current++;
    setBusy(true);
    setError('');
    try {
      await invokeCmd('key_clear', {});
      setResult(null);
      setSecret('');
      setConfirmClear(false);
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally { setBusy(false); }
  };

  const text = result ? KEY_TEST_TEXT[result.kind] : null;

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">AI 与密钥</h2>
      <p className="wp-section-sub">让 AI 帮你从群消息里挑出要做的事。不想用 AI 也可以纯手动记待办。</p>
      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <ServiceConfigCard cfg={cfg} busy={busy} onChanged={onChanged} onDirty={value => { setDirty(value); setConfirmClear(false); }} />

      <div className="wp-card">
        <div className="wp-card-title">2. 粘贴你的密钥（API Key）</div>
        <p className="wp-card-note">
          {dirty ? '请先保存或取消上方更改。'
            : preset?.id === 'cliproxyapi' ? '使用本机代理配置的客户端密钥。请勿填写代理管理密码或上游服务密钥。'
            : preset?.consoleUrl ? `请在上方「${preset.shortName}」服务后台创建并复制 API 密钥。`
            : '请使用当前模型服务提供的 API 密钥。'}
        </p>
        <div className={`wp-key-status ${!dirty && keySource !== 'none' ? 'is-ready' : ''}`}>
          <KeyRound aria-hidden="true" size={15} />
          <div>
            <strong>{dirty ? '接口更改尚未生效' : sourceText.status}</strong>
            <span>
              {dirty ? '当前仍使用原配置。预览操作不会发送密钥或聊天内容。' : fromEnv
                ? '这台电脑已通过环境变量提供密钥，无需重复填写。'
                : keySource === 'dpapi'
                  ? '密钥已加密保存在本机。换密钥时重新粘贴即可。'
                  : preset?.keyHint ?? '粘贴密钥后点「测试并保存」'}
            </span>
          </div>
        </div>

        {!fromEnv && (
          <>
            <label className="wp-field">
              <span className="wp-field-label">API 密钥</span>
              <input
                className="wp-input"
                type="password"
                aria-label="API 密钥"
                aria-describedby="service-test-destination"
                value={secret}
                placeholder={dirty ? '' : keySource === 'dpapi' ? '已保存（输入新密钥可替换）' : preset?.keyHint ?? '粘贴服务商提供的密钥'}
                disabled={busy || dirty}
                onChange={(e) => { version.current++; setSecret(e.target.value); setResult(null); setError(''); setConfirmClear(false); }}
                autoComplete="off"
                spellCheck={false}
              />
              <span id="service-test-destination" className="wp-field-hint">
                {!dirty && <>测试只向 <code>{requestUrl(cfg.advanced)}</code> 发送验证请求，使用 <code>{PROTOCOLS[cfg.advanced.protocol ?? 'chat'].auth}</code> 鉴权，不带聊天消息。通过后在本机加密保存。</>}
              </span>
            </label>
            <div className="wp-card-actions">
              <button
                type="button"
                className="wp-btn wp-btn--primary"
                onClick={() => void test()}
                disabled={!canTestService(dirty, busy, secret)}
              >
                {busy ? '正在测试…' : result && !result.ok ? '重新测试' : '测试并保存'}
              </button>
              {keySource === 'dpapi' ? (
                <button type="button" className="wp-btn wp-btn--ghost" disabled={busy || dirty || confirmClear} onClick={() => setConfirmClear(true)}>
                  清除密钥
                </button>
              ) : null}
            </div>
            {confirmClear && (
              <div className="wp-inline-confirm">
                <p>清除后这台电脑会暂停 AI 自动整理，已有待办不受影响。</p>
                <div className="wp-card-actions">
                  <button type="button" className="wp-btn" disabled={busy} onClick={() => setConfirmClear(false)}>取消</button>
                  <button type="button" className="wp-btn wp-btn--danger" disabled={busy} onClick={() => void clear()}>确认清除</button>
                </div>
              </div>
            )}
          </>
        )}

        {!dirty && result && text ? (
          <div className={result.ok ? 'wp-test-result wp-test-result--ok' : 'wp-test-result wp-test-result--warn'} role="status">
            <div className="wp-card-title">{text.message}</div>
            <div className="wp-card-note">{result.ok
              ? cfg.privacy.modelNoticeAccepted ? '已允许使用此服务整理选中的聊天。' : '尚未允许发送聊天文字。'
              : text.nextAction}</div>
            {result.ok && !cfg.privacy.modelNoticeAccepted &&
              <button type="button" className="wp-btn wp-btn--ghost" onClick={onPrivacy}>查看 AI 整理授权</button>}
            {!result.ok && (result.kind === 'badModel' || result.kind === 'unknown') ? <DiagnosticCopy /> : null}
          </div>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">用量与花费保护</div>
        <div className="wp-usage-strip">
          <div><span>今日整理</span><strong>{cfg.usage.todayCalls} 次</strong></div>
          <div><span>本月整理</span><strong>{cfg.usage.monthCalls} 次</strong></div>
          <div><span>今日估算</span><strong>约 ¥{yuan(cfg.usage.todayEstMicro)}</strong></div>
          <div><span>本月估算</span><strong>约 ¥{yuan(cfg.usage.monthEstMicro)}</strong></div>
        </div>
        <p className="wp-card-note">按本机记录估算，实际扣费和剩余额度以你在服务商后台看到的为准。</p>
        {(usageWarning(cfg.usage.todayCalls, cfg.usage.capDailyCalls) || usageWarning(cfg.usage.monthCalls, cfg.usage.capMonthlyCalls)) && (
          <p className="wp-cov-gap" role="status">
            {usageWarning(cfg.usage.todayCalls, cfg.usage.capDailyCalls) || usageWarning(cfg.usage.monthCalls, cfg.usage.capMonthlyCalls)}
          </p>
        )}
        <details className="wp-service-advanced">
          <summary>设置每天 / 每月最多花多少（可选）</summary>
          <form noValidate onSubmit={e => { e.preventDefault(); void saveLimits(e.currentTarget); }} onInput={() => setCapMessage('')}>
            <div className="wp-form-row">
              <label className="wp-field">
                <span className="wp-field-label">每天最多调用次数</span>
                <input
                  className="wp-input"
                  type="number"
                  min={0}
                  name="daily" disabled={savingCap} key={cfg.usage.capDailyCalls}
                  defaultValue={cfg.usage.capDailyCalls ?? 0}
                />
              </label>
              <label className="wp-field">
                <span className="wp-field-label">每月最多调用次数</span>
                <input
                  className="wp-input"
                  type="number"
                  min={0}
                  name="monthly" disabled={savingCap} key={cfg.usage.capMonthlyCalls}
                  defaultValue={cfg.usage.capMonthlyCalls ?? 0}
                />
              </label>
            </div>
            <p className="wp-card-note">
              填 0 表示不限次数。到达上限后暂停新的 AI 识别，未处理的消息会先留着，不会丢。
            </p>
            <button type="submit" className="wp-btn wp-btn--primary" disabled={savingCap}>{savingCap ? '保存中…' : '保存用量上限'}</button>
            {capMessage && <p className="wp-card-note" role="status">{capMessage}</p>}
          </form>
        </details>
      </div>
    </section>
  );
}
