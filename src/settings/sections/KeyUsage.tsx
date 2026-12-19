/**
 * 设置 · 密钥与用量：密钥测试 + 本机估算消耗。
 *
 * - 只展示本机估算消耗与条数上限，不冒充服务商真实余额。
 * - 密钥来源三态（`cfg.advanced.keySource`）：
 *   `env` 开发环境注入 → 中性提示、不显示密钥任何字符；
 *   `dpapi` 成员粘贴保存 → 「已保存」；
 *   `none` 无密钥 → 唯一入口「粘贴密钥 → 测试」。
 * - 密钥值只在输入框里存在：不写入本地存储、不回显、不进地址栏与剪贴板。
 */

import React, { useEffect, useRef, useState } from 'react';
import type { ConfigView, KeySource, TestResult } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { KEY_SOURCE_TEXT, KEY_TEST_TEXT, toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { callLimit, usageWarning, validServiceAddress } from './serviceSettings';
import { EVT } from '../../ipc/contract';
import { listenEvent } from '../../ipc/events';

export interface KeyUsageProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

/** 微元 → 元（两位小数） */
function yuan(micro: number): string {
  return (micro / 1_000_000).toFixed(2);
}

export function KeyUsage({ cfg, onChanged }: KeyUsageProps): React.ReactElement {
  const [secret, setSecret] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [capMessage, setCapMessage] = useState('');
  const [savingCap, setSavingCap] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [baseUrl, setBaseUrl] = useState(cfg.advanced.baseUrl);
  const [modelName, setModelName] = useState(cfg.advanced.model);
  const [svcBusy, setSvcBusy] = useState(false);
  const [svcMsg, setSvcMsg] = useState('');
  const version = useRef(0);

  useEffect(() => {
    setBaseUrl(cfg.advanced.baseUrl);
    setModelName(cfg.advanced.model);
  }, [cfg.advanced.baseUrl, cfg.advanced.model]);

  const saveService = async (): Promise<void> => {
    setSvcMsg('');
    setError('');
    if (!validServiceAddress(baseUrl)) {
      setError('请填写完整的服务地址（https://...），不要在地址中附加账号或密钥参数。');
      return;
    }
    if (!modelName.trim()) {
      setError('请填写模型名称。');
      return;
    }
    setSvcBusy(true);
    try {
      const changed = baseUrl.trim().replace(/\/+$/, '') !== cfg.advanced.baseUrl.replace(/\/+$/, '');
      await invokeCmd('cfg_patch', { patch: { advanced: { baseUrl: baseUrl.trim(), model: modelName.trim() } } });
      await onChanged();
      setSvcMsg(changed ? '服务地址已更新。若已切换服务，请重新确认外发并测试密钥。' : '模型配置已保存。');
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setSvcBusy(false);
    }
  };

  /** 密钥来源以配置为准（后端未提供时按未填写处理） */
  const keySource: KeySource = cfg.advanced.keySource ?? 'none';
  const fromEnv = keySource === 'env';
  const sourceText = KEY_SOURCE_TEXT[keySource];

  useEffect(() => {
    const id = ++version.current;
    void invokeCmd('key_status', {})
      .then((s) => {
        if (id === version.current && s.present && s.lastResult) setResult(s.lastResult);
      })
      .catch(() => {
        if (id === version.current) setError('无法核实上一次测试结果。请重新测试，或稍后再试。');
      });
    return () => { version.current++; };
  }, [cfg.advanced.baseUrl, cfg.advanced.model]);

  useEffect(() => listenEvent(EVT.usageChanged, () => void onChanged()), [onChanged]);

  const saveLimits = async (form: HTMLFormElement) => {
    const values = new FormData(form);
    const capDailyCalls = callLimit(String(values.get('daily')));
    const capMonthlyCalls = callLimit(String(values.get('monthly')));
    if (capDailyCalls === null || capMonthlyCalls === null) {
      setCapMessage('请分别填写非负整数。输入 0 表示不设上限，原设置未改变。');
      return;
    }
    setSavingCap(true);
    setCapMessage('');
    try {
      await invokeCmd('cfg_patch', { patch: { usage: { capDailyCalls, capMonthlyCalls } } });
      await onChanged();
      setCapMessage('本机调用上限已保存。');
    } catch (e) { setCapMessage(toAppError(e).userMessage); }
    finally { setSavingCap(false); }
  };

  const test = async (): Promise<void> => {
    version.current++;
    setResult(null);
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('key_test_and_save', { secret: secret.trim() }, 25_000);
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
      <h2 className="wp-section-title">密钥与用量</h2>
      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">识别服务</div>
        <p className="wp-card-note">支持 OpenAI 兼容接口，可直接调整服务地址与模型名。</p>
        <label className="wp-field">
          <span className="wp-field-label">服务地址</span>
          <input className="wp-input" value={baseUrl} disabled={svcBusy || busy} autoComplete="off" spellCheck={false}
            onChange={(e) => { setSvcMsg(''); setError(''); setBaseUrl(e.target.value); }} />
        </label>
        <label className="wp-field">
          <span className="wp-field-label">模型名称</span>
          <input className="wp-input" value={modelName} disabled={svcBusy || busy} spellCheck={false}
            onChange={(e) => { setSvcMsg(''); setError(''); setModelName(e.target.value); }} />
        </label>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn" disabled={svcBusy || busy} onClick={() => void saveService()}>
            {svcBusy ? '正在保存…' : '保存服务配置'}
          </button>
          {svcMsg ? <span className="wp-card-note">{svcMsg}</span> : null}
        </div>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">我的密钥</div>
        <p className="wp-card-note">测试会将密钥发送至 <bdi>{cfg.advanced.baseUrl}</bdi>，不会附带群消息。请先核对地址。</p>
        <div className={fromEnv ? 'wp-card wp-card--ok' : 'wp-card'}>
          <div className="wp-card-title">{sourceText.status}</div>
          <div className="wp-card-note">{fromEnv ? '本机已提供密钥，无需再次填写。如需更换，请联系管理员。' : sourceText.hint}</div>
        </div>
        {!fromEnv && <><label className="wp-field">
          <span className="wp-field-label">密钥</span>
          <input
            className="wp-input"
            type="password"
            value={secret}
            placeholder={
              fromEnv ? '想换成自己的密钥时粘贴在这里' : keySource === 'dpapi' ? '已保存，重新粘贴可覆盖' : '粘贴密钥'
            }
            disabled={busy}
            onChange={(e) => { version.current++; setSecret(e.target.value); setResult(null); setError(''); setConfirmClear(false); }}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className="wp-card-actions">
          <button
            type="button"
            className="wp-btn wp-btn--primary"
            onClick={() => void test()}
            disabled={busy || secret.trim().length === 0}
          >
            {busy ? '正在测试…' : result && !result.ok ? '重试' : '测试并保存'}
          </button>
          {keySource === 'dpapi' ? (
            <button type="button" className="wp-btn wp-btn--ghost" disabled={busy || confirmClear} onClick={() => setConfirmClear(true)}>
              清除密钥
            </button>
          ) : null}
        </div>
        {confirmClear && <div className="wp-card wp-card--warn">
          <p>清除本机保存的密钥后，新的群消息将无法在线识别。已有待办会保留。</p>
          <div className="wp-card-actions">
            <button type="button" className="wp-btn" disabled={busy} onClick={() => setConfirmClear(false)}>取消</button>
            <button type="button" className="wp-btn wp-btn--danger" disabled={busy} onClick={() => void clear()}>确认清除</button>
          </div>
        </div>}</>}

        {!fromEnv && result && text ? (
          <div className={result.ok ? 'wp-card wp-card--ok' : 'wp-card wp-card--warn'}>
            <div className="wp-card-title">{text.message}</div>
            <div className="wp-card-note">{result.ok ? '密钥已保存在本机。' : text.nextAction}</div>
            {!result.ok && (result.kind === 'badModel' || result.kind === 'unknown') ? (
              <div className="wp-card-actions">
                <DiagnosticCopy />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="wp-card">
        <div className="wp-card-title">本机估算消耗</div>
        <p className="wp-card-note">
          一次调用可能处理多条消息。这里显示本机估算，实际费用和余额请向服务商核对。
        </p>
        <div className="wp-usage-grid">
          <div className="wp-usage-cell">
            <span className="wp-usage-label">今日调用次数</span>
            <span className="wp-usage-value">{cfg.usage.todayCalls}</span>
            {cfg.usage.capDailyCalls ? (
              <>
                <span className="wp-usage-cap">上限 {cfg.usage.capDailyCalls}</span>
                <div className="wp-usage-bar" aria-hidden="true">
                  <div
                    className={`wp-usage-bar-fill ${cfg.usage.todayCalls >= cfg.usage.capDailyCalls ? 'wp-usage-bar-fill--danger' : cfg.usage.todayCalls >= cfg.usage.capDailyCalls * 0.8 ? 'wp-usage-bar-fill--warn' : ''}`}
                    style={{ width: `${Math.min(100, Math.round((cfg.usage.todayCalls / cfg.usage.capDailyCalls) * 100))}%` }}
                  />
                </div>
              </>
            ) : null}
            <span className="wp-cov-gap">{usageWarning(cfg.usage.todayCalls, cfg.usage.capDailyCalls)}</span>
          </div>
          <div className="wp-usage-cell">
            <span className="wp-usage-label">本月调用次数</span>
            <span className="wp-usage-value">{cfg.usage.monthCalls}</span>
            {cfg.usage.capMonthlyCalls ? (
              <>
                <span className="wp-usage-cap">上限 {cfg.usage.capMonthlyCalls}</span>
                <div className="wp-usage-bar" aria-hidden="true">
                  <div
                    className={`wp-usage-bar-fill ${cfg.usage.monthCalls >= cfg.usage.capMonthlyCalls ? 'wp-usage-bar-fill--danger' : cfg.usage.monthCalls >= cfg.usage.capMonthlyCalls * 0.8 ? 'wp-usage-bar-fill--warn' : ''}`}
                    style={{ width: `${Math.min(100, Math.round((cfg.usage.monthCalls / cfg.usage.capMonthlyCalls) * 100))}%` }}
                  />
                </div>
              </>
            ) : null}
            <span className="wp-cov-gap">{usageWarning(cfg.usage.monthCalls, cfg.usage.capMonthlyCalls)}</span>
          </div>
          <div className="wp-usage-cell">
            <span className="wp-usage-label">今日估算</span>
            <span className="wp-usage-value">约 {yuan(cfg.usage.todayEstMicro)} 元</span>
          </div>
          <div className="wp-usage-cell">
            <span className="wp-usage-label">本月估算</span>
            <span className="wp-usage-value">约 {yuan(cfg.usage.monthEstMicro)} 元</span>
          </div>
        </div>
        <form noValidate onSubmit={e => { e.preventDefault(); void saveLimits(e.currentTarget); }} onInput={() => setCapMessage('')}>
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">今日调用次数上限</span>
            <input
              className="wp-input"
              type="number"
              min={0}
              name="daily" disabled={savingCap} key={cfg.usage.capDailyCalls}
              defaultValue={cfg.usage.capDailyCalls ?? 0}
            />
          </label>
          <label className="wp-field">
            <span className="wp-field-label">本月调用次数上限</span>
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
          0 表示不设上限。达到 80% 时在这里提示。到达上限后暂停新的付费识别，未处理的消息保留为待分析。
        </p>
        <button type="submit" className="wp-btn wp-btn--primary" disabled={savingCap}>{savingCap ? '保存中…' : '保存用量上限'}</button>
        {capMessage && <p className="wp-card-note" role="status">{capMessage}</p>}
        </form>
      </div>
    </section>
  );
}
