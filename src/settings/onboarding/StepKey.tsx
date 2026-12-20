import { ServiceConfigCard } from '../sections/ServiceConfigCard';
import { canTestService } from '../sections/serviceSettings';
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
import type { ConfigView, KeySource, TestResult } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { KEY_SOURCE_TEXT, KEY_TEST_TEXT, toAppError } from '../../lib/labels';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';

export interface StepKeyProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
  keySource: KeySource;
  onNext: () => void;
  onBack: () => void;
}

export function StepKey({ onNext, onBack, cfg, onChanged, keySource: initialSource }: StepKeyProps): React.ReactElement {
  const [dirty, setDirty] = useState(false);
  const [secret, setSecret] = useState('');
  const [keySource, setKeySource] = useState<KeySource>(initialSource);
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(initialSource === 'dpapi');
  const [error, setError] = useState('');

  useEffect(() => {
    if (initialSource !== 'dpapi') return;
    let active = true;
    void invokeCmd('key_status', {}).then(s => {
      if (active && s.present && s.lastResult) setResult(s.lastResult);
    }).catch(() => {
      if (active) setError('暂时无法核实上一次测试结果。请重新粘贴并测试，或稍后再试。');
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  const test = async (): Promise<void> => {
    if (!canTestService(dirty, busy, secret)) return;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const res = await invokeCmd('key_test_and_save', { secret: secret.trim() }, 25_000);
      setResult(res);
      if (res.ok) {
        setSecret('');
        setKeySource(keySource === 'env' ? 'env' : 'dpapi');
      }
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
  const canNext = !dirty && !busy && !secret.trim() && ((ok && keySource === 'dpapi') || fromEnv);

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">填写你的密钥</h2>
      <p className="wp-step-desc">
        粘贴你的密钥并测试。继续后，所选群的群名、消息片段、发言人、时间、你的昵称及相关待办标题将发往 {cfg.advanced.baseUrl}，用于识别待办。请确认这些群适合使用此服务。
      </p>

      {error ? <div className="wp-error" role="alert">{error}</div> : null}

      <details><summary>更改服务地址与名称</summary>
        <ServiceConfigCard cfg={cfg} busy={busy} onChanged={onChanged} onDirty={setDirty}/>
      </details>
      {dirty && <p role="status">请先保存服务配置，再测试密钥。</p>}
      <div className={fromEnv ? 'wp-card wp-card--ok' : 'wp-card'}>
        <div className="wp-card-title">{sourceText.status}</div>
        <div className="wp-card-note">{fromEnv ? '本机已提供密钥，无需再次填写。实际可用性需在读取时确认。' :
          keySource === 'dpapi' && !result && !busy ? '尚未核实当前服务。请重新粘贴密钥并测试。' : sourceText.hint}</div>
      </div>

      {!fromEnv && <><label className="wp-field">
        <span className="wp-field-label">密钥</span>
        <input
          className="wp-input"
          type="password"
          value={secret}
          placeholder={fromEnv ? '想换成自己的密钥时粘贴在这里' : keySource === 'dpapi' ? '已保存，重新粘贴可覆盖' : '粘贴密钥'}
          disabled={busy}
          onChange={(e) => { setSecret(e.target.value); setResult(null); setError(''); }}
          autoComplete="off"
          spellCheck={false}
        />
      </label>

      <div className="wp-step-inline">
        <button
          type="button"
          className="wp-btn wp-btn--ghost"
          onClick={() => void test()}
          disabled={!canTestService(dirty, busy, secret)}
        >
          {busy ? secret ? '正在测试…' : '正在核实…' : result && !ok ? '重试' : '测试并保存'}
        </button>
      </div></>}

      {!fromEnv && result && text ? (
        <div className={ok ? 'wp-card wp-card--ok' : 'wp-card wp-card--warn'}>
          <div className="wp-card-title">{text.message}</div>
          <div className="wp-card-note">下一步：{text.nextAction}</div>
          {result.latencyMs ? <div className="wp-card-row">响应时间：{result.latencyMs} 毫秒</div> : null}
          {!ok && (result.kind === 'badModel' || result.kind === 'unknown') && <DiagnosticCopy />}
        </div>
      ) : null}

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext} disabled={!canNext}>
          确认外发范围，下一步
        </button>
      </div>
    </div>
  );
}
