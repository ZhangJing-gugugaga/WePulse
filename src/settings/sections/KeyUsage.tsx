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

import React, { useEffect, useState } from 'react';
import type { ConfigView, KeySource, TestResult } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { KEY_SOURCE_TEXT, KEY_TEST_TEXT, toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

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

  /** 密钥来源以配置为准（后端未提供时按未填写处理） */
  const keySource: KeySource = cfg.advanced.keySource ?? 'none';
  const fromEnv = keySource === 'env';
  const sourceText = KEY_SOURCE_TEXT[keySource];

  useEffect(() => {
    void invokeCmd('key_status', {})
      .then((s) => {
        if (s.present && s.lastResult?.ok) setResult(s.lastResult);
      })
      .catch(() => {
        /* 取不到状态时忽略 */
      });
  }, []);

  const test = async (): Promise<void> => {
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
    try {
      await invokeCmd('key_clear', {});
      setResult(null);
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    }
  };

  const text = result ? KEY_TEST_TEXT[result.kind] : null;

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">密钥与用量</h2>
      {error ? <div className="wp-error">{error}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">我的密钥</div>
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
            onChange={(e) => { setSecret(e.target.value); setResult(null); setError(''); }}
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
            <button type="button" className="wp-btn wp-btn--ghost" disabled={busy} onClick={() => void clear()}>
              清除密钥
            </button>
          ) : null}
        </div></>}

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
              <span className="wp-usage-cap">上限 {cfg.usage.capDailyCalls}</span>
            ) : null}
          </div>
          <div className="wp-usage-cell">
            <span className="wp-usage-label">本月调用次数</span>
            <span className="wp-usage-value">{cfg.usage.monthCalls}</span>
            {cfg.usage.capMonthlyCalls ? (
              <span className="wp-usage-cap">上限 {cfg.usage.capMonthlyCalls}</span>
            ) : null}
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
        <div className="wp-form-row">
          <label className="wp-field">
            <span className="wp-field-label">今日调用次数上限</span>
            <input
              className="wp-input"
              type="number"
              min={0}
              value={cfg.usage.capDailyCalls ?? 0}
              onChange={(e) =>
                void invokeCmd('cfg_patch', {
                  patch: { usage: { capDailyCalls: Math.max(0, Number(e.target.value) || 0) } },
                }).then(() => onChanged()).catch(e => setError(toAppError(e).userMessage))
              }
            />
          </label>
          <label className="wp-field">
            <span className="wp-field-label">本月调用次数上限</span>
            <input
              className="wp-input"
              type="number"
              min={0}
              value={cfg.usage.capMonthlyCalls ?? 0}
              onChange={(e) =>
                void invokeCmd('cfg_patch', {
                  patch: { usage: { capMonthlyCalls: Math.max(0, Number(e.target.value) || 0) } },
                }).then(() => onChanged()).catch(e => setError(toAppError(e).userMessage))
              }
            />
          </label>
        </div>
        <p className="wp-card-note">
          达到上限后，新的消息先进入「待分析」，明确提到你且带时间的消息仍会生成待办，并标明未经确认。
        </p>
      </div>
    </section>
  );
}
