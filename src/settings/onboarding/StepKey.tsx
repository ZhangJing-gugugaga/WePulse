/**
 * 引导第 3 步：填写密钥并测试。
 *
 * - 四种结果（可用 / 密钥不对 / 余额不足 / 网络不通）各有独立文案与唯一下一步，
 *   文案取自 `src/lib/labels.ts` 的 `KEY_TEST_TEXT`（与 5.3 错误码表同源）。
 * - 密钥来源三态（`cfg.advanced.keySource`）：
 *   - `env`：开发环境注入 → 中性提示，成员不需要粘贴，也不显示密钥任何字符；
 *   - `dpapi`：成员粘贴并保存 → 显示「已保存」；
 *   - `none`：没有密钥 → 唯一入口是「粘贴密钥 → 测试」。
 * - 密钥值只在输入框里存在，不写入本地存储、不回显、不进地址栏。
 */

import React, { useEffect, useState } from 'react';
import type { KeySource, TestResult } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { KEY_SOURCE_TEXT, KEY_TEST_TEXT, toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

export interface StepKeyProps {
  endpoint: string;
  onNext: () => void;
  onBack: () => void;
}

export function StepKey({ onNext, onBack, endpoint }: StepKeyProps): React.ReactElement {
  const [secret, setSecret] = useState('');
  const [keySource, setKeySource] = useState<KeySource>('none');
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const cfg = await invokeCmd('cfg_get', {});
        setKeySource(cfg.advanced.keySource ?? 'none');
      } catch {
        /* 配置拿不到时按未填写处理 */
      }
      try {
        const s = await invokeCmd('key_status', {});
        if (s.lastResult) setResult(s.lastResult);
      } catch {
        /* 状态拿不到时忽略 */
      }
    })();
  }, []);

  const test = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('key_test_and_save', { secret });
      setResult(res);
      // 保存成功后来源变为「自己保存的密钥」；输入框清空，不留密钥字符
      setSecret('');
      setKeySource(res.ok ? 'dpapi' : keySource === 'env' ? 'env' : 'none');
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const text = result ? KEY_TEST_TEXT[result.kind] : null;
  const ok = result?.ok === true;
  const sourceText = KEY_SOURCE_TEXT[keySource];
  const fromEnv = keySource === 'env';
  const canNext = ok || fromEnv;

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">填写你的密钥</h2>
      <p className="wp-step-desc">
        粘贴你的密钥并测试。继续后，所选群的群名、消息片段、发言人、时间、你的昵称及相关待办标题将发往 {endpoint}，用于识别待办。请确认这些群适合使用此服务。
      </p>

      {error ? <div className="wp-error">{error}</div> : null}

      {/* 密钥来源三态 */}
      <div className={fromEnv ? 'wp-card wp-card--ok' : 'wp-card'}>
        <div className="wp-card-title">{sourceText.status}</div>
        <div className="wp-card-note">{sourceText.hint}</div>
      </div>

      <label className="wp-field">
        <span className="wp-field-label">密钥</span>
        <input
          className="wp-input"
          type="password"
          value={secret}
          placeholder={fromEnv ? '想换成自己的密钥时粘贴在这里' : keySource === 'dpapi' ? '已保存，重新粘贴可覆盖' : '粘贴密钥'}
          onChange={(e) => setSecret(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <div className="wp-step-inline">
        <button
          type="button"
          className="wp-btn wp-btn--ghost"
          onClick={() => void test()}
          disabled={busy || secret.trim().length === 0}
        >
          {busy ? '正在测试…' : '测试'}
        </button>
      </div>

      {result && text ? (
        <div className={ok ? 'wp-card wp-card--ok' : 'wp-card wp-card--warn'}>
          <div className="wp-card-title">{text.message}</div>
          <div className="wp-card-note">下一步：{text.nextAction}</div>
          {result.latencyMs ? <div className="wp-card-row">响应时间：{result.latencyMs} 毫秒</div> : null}
          {!ok ? (
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void test()} disabled={busy}>
                重试
              </button>
              {result.kind === 'badModel' || result.kind === 'unknown' ? <DiagnosticCopy /> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext} disabled={!canNext}>
          下一步
        </button>
      </div>
    </div>
  );
}
