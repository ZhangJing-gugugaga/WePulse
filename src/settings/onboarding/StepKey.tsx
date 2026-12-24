import { ServiceConfigCard } from '../sections/ServiceConfigCard';
import { canTestService } from '../sections/serviceSettings';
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
  }, [initialSource]);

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
      <h2 className="wp-step-title">确认读取与外发范围</h2>
      <p className="wp-step-desc">
        开启自动整理前，先确认下面四件事。如果你不需要自动识别，可随时点左下角「先用本机清单」或手动导入，完全只在本机使用。
      </p>

      {/* 一屏讲清四件事，无需业务人员自行判断技术细节 */}
      <dl className="wp-scope-summary">
        <div>
          <dt>会读取什么</dt>
          <dd>只读取你下一步主动勾选的群聊或私聊记录，未勾选的群绝不读取。</dd>
        </div>
        <div>
          <dt>发给谁处理</dt>
          <dd>
            仅所选群的必要消息片段会发往当前配置的服务地址（<code>{cfg.advanced.baseUrl}</code>）。涉及机密合同或客户敏感群，请先确认是否属于公司允许范围。
          </dd>
        </div>
        <div>
          <dt>能否只在本机用</dt>
          <dd>可以。随时点「先用本机清单」或通过粘贴/导入记录整理待办，不外发任何聊天内容。</dd>
        </div>
        <div>
          <dt>暂停后会留下什么</dt>
          <dd>暂停后立即停止读取与外发；已生成的待办和本机记录保留在这台电脑上，可在「隐私与备份」随时清理。</dd>
        </div>
      </dl>

      {error ? (
        <div className="wp-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className={fromEnv ? 'wp-card wp-card--ok' : 'wp-card'}>
        <div className="wp-card-title">
          {fromEnv ? '团队/公司已预配识别服务（推荐，无需你手动填密钥）' : sourceText.status}
        </div>
        <div className="wp-card-note">
          {fromEnv
            ? '服务地址、额度与密钥已由团队统一配置。你只需确认上面的外发说明，下一步直接选群和核对昵称。'
            : keySource === 'dpapi' && !result && !busy
              ? '尚未核实当前服务。请重新粘贴密钥并测试，或联系管理员获取统一配置。'
              : '若公司未统一配置，可将团队发放的密钥粘贴到下方并测试。'}
        </div>
      </div>

      {!fromEnv && (
        <>
          <label className="wp-field">
            <span className="wp-field-label">服务密钥</span>
            <input
              className="wp-input"
              type="password"
              value={secret}
              placeholder={keySource === 'dpapi' ? '已保存，重新粘贴可覆盖' : '粘贴团队发放的密钥'}
              disabled={busy}
              onChange={(e) => {
                setSecret(e.target.value);
                setResult(null);
                setError('');
              }}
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
              {busy ? (secret ? '正在测试…' : '正在核实…') : result && !ok ? '重试' : '测试并保存'}
            </button>
          </div>

          <details>
            <summary>管理员选项：更改服务地址与名称</summary>
            <ServiceConfigCard cfg={cfg} busy={busy} onChanged={onChanged} onDirty={setDirty} />
          </details>
          {dirty && <p role="status">请先保存服务配置，再测试密钥。</p>}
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
          确认范围，去选群
        </button>
      </div>
    </div>
  );
}
