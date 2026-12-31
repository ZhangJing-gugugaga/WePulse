import { ServiceConfigCard } from '../sections/ServiceConfigCard';
import { canTestService, verificationRequest } from '../sections/serviceSettings';
/**
 * 引导第 3 步：一屏讲清读取与外发范围 + 区分「公司已预配」与「自行配置」。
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

export function StepKey({
  onNext,
  onBack,
  cfg,
  onChanged,
  keySource: initialSource,
}: StepKeyProps): React.ReactElement {
  const [dirty, setDirty] = useState(false);
  const [secret, setSecret] = useState('');
  const [keySource, setKeySource] = useState<KeySource>(initialSource);
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState(initialSource === 'dpapi');
  const [error, setError] = useState('');

  useEffect(() => {
    setKeySource(initialSource);
    setSecret('');
    setError('');
    setDirty(false);
    setResult(null);
    setBusy(initialSource === 'dpapi');
    if (initialSource !== 'dpapi') return;
    let active = true;
    void invokeCmd('key_status', {})
      .then((s) => {
        if (active && s.present && s.lastResult) setResult(s.lastResult);
      })
      .catch(() => {
        if (active) setError('暂时无法核实上一次测试结果。请重新粘贴并测试，或稍后再试。');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [initialSource, cfg.advanced.baseUrl, cfg.advanced.model, cfg.advanced.protocol]);

  const test = async (): Promise<void> => {
    if (!canTestService(dirty, busy, secret)) return;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const res = await invokeCmd('key_test_and_save', verificationRequest(cfg.advanced, secret), 25_000);
      setResult(res);
      if (res.ok) {
        setSecret('');
        setKeySource(keySource === 'env' ? 'env' : 'dpapi');
        await onChanged();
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
      <h2 className="wp-step-title">选择整理待办的 AI 服务</h2>
      <p className="wp-step-desc">
        {fromEnv ? '请核对团队预设的服务地址和读取范围。' : '保存服务配置后，粘贴密钥并测试。测试不发送聊天内容。'}
      </p>

      <dl className="wp-scope-summary">
        <div>
          <dt>读哪些会话</dt>
          <dd>仅整理下一步勾选的群聊和私聊。</dd>
        </div>
        <div>
          <dt>发给哪个 AI</dt>
          <dd>必要文字、发言人、时间和你的群昵称会发往 <code>{cfg.advanced.baseUrl}</code>。</dd>
        </div>
        <div>
          <dt>密钥放哪</dt>
          <dd>密钥只加密保存在这台电脑上，不会写进日志或备份文件。</dd>
        </div>
        <div>
          <dt>不想用 AI</dt>
          <dd>可选「先手动记待办」，也可随时关闭自动整理。</dd>
        </div>
      </dl>

      {error ? (
        <div className="wp-error" role="alert">
          {error}
        </div>
      ) : null}

      {fromEnv ? (
        <div className="wp-card wp-card--ok">
          <div className="wp-card-title">这台电脑已预配密钥</div>
          <div className="wp-card-note">团队已统一配置好服务地址和密钥，无需手动填写，可以直接选择会话。</div>
        </div>
      ) : (
        <>
          <ServiceConfigCard cfg={cfg} busy={busy} onChanged={onChanged} onDirty={setDirty} />

          <div className="wp-card">
            <div className="wp-card-title">粘贴密钥并测试</div>
            <div className="wp-card-note">
              {keySource === 'dpapi'
                ? '本机已保存过密钥，状态：' + sourceText.status + '。重新粘贴可替换。'
                : sourceText.status + '。密钥通常在服务商后台的「API Keys」页面生成。'}
            </div>
            <label className="wp-field">
              <span className="wp-field-label">API 密钥</span>
              <input
                className="wp-input"
                type="password"
                value={secret}
                placeholder={keySource === 'dpapi' ? '已保存，重新粘贴可覆盖' : '粘贴 API 密钥'}
                disabled={busy || dirty}
                onChange={(e) => {
                  setSecret(e.target.value);
                  setResult(null);
                  setError('');
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {dirty && <p role="status" className="wp-card-note">请先保存上方手动修改的接口配置，再测试密钥。</p>}
            <div className="wp-step-inline">
              <button
                type="button"
                className="wp-btn wp-btn--primary"
                onClick={() => void test()}
                disabled={!canTestService(dirty, busy, secret)}
              >
                {busy ? '正在测试…' : result && !ok ? '重新测试' : '测试并保存'}
              </button>
            </div>
          </div>
        </>
      )}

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
          下一步，选择会话
        </button>
      </div>
    </div>
  );
}
