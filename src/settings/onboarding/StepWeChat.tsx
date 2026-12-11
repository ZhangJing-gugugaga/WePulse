/**
 * 引导第 2 步：连接微信（检测帐号 + 确认风险提示）。
 *
 * 检测到微信已安装但找不到聊天记录存放位置时，**不显示「连接失败」死胡同**，
 * 改为展示「告诉我们聊天记录放在哪」的图文指引页（`PathSetupGuide`）。
 * 失败时永远给一个可执行的下一步：填路径、重新检测，或复制诊断信息发给管理员。
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { WxDetect } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, PATH_SETUP } from '../../lib/labels';
import { formatRelative } from '../../lib/format';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { PathSetupGuide } from './PathSetupGuide';
import { needsPathSetup, isNotLoggedInYet } from './needsPathSetup';

export { needsPathSetup, isNotLoggedInYet };

export interface StepWeChatProps {
  riskAccepted: boolean;
  onAcceptRisk: (accepted: boolean) => void;
  onNext: () => void;
  onBack: () => void;
}

export function StepWeChat({
  riskAccepted,
  onAcceptRisk,
  onNext,
  onBack,
}: StepWeChatProps): React.ReactElement {
  const [detect, setDetect] = useState<WxDetect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>('');
  // 勾选先本地生效（乐观更新），再由父组件持久化
  const [accepted, setAccepted] = useState(riskAccepted);

  useEffect(() => {
    setAccepted(riskAccepted);
  }, [riskAccepted]);

  const runDetect = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await invokeCmd('wx_detect', {});
      setDetect(res);
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void runDetect();
  }, [runDetect]);

  const available = detect?.available === true;
  const showPathGuide = needsPathSetup(detect);
  const notLoggedIn = isNotLoggedInYet(detect);
  const canNext = available && accepted;

  return (
    <div className="wp-step">
      <h2 className="wp-step-title">连接电脑版微信</h2>
      <p className="wp-step-desc">请先打开并登录电脑版微信，然后点「重新检测」。</p>

      {error ? <div className="wp-error">{error}</div> : null}

      {detect ? (
        available ? (
          <div className="wp-card wp-card--ok">
            <div className="wp-card-title">已找到你的微信帐号</div>
            <div className="wp-card-row">帐号：{detect.accountMasked ?? '—'}</div>
            <div className="wp-card-row">微信版本：{detect.wxVersion ?? '—'}</div>
            {detect.lastOkReadAt ? (
              <div className="wp-card-row">上次成功读取：{formatRelative(detect.lastOkReadAt)}</div>
            ) : null}
            <div className="wp-card-note">
              我们只读取你选中的群，不会发消息，也不会改动微信里的任何内容。
            </div>
          </div>
        ) : showPathGuide ? (
          <PathSetupGuide
            hint={detect.hint}
            reason={detect.reason}
            onDetect={(res) => setDetect(res)}
            onResolved={(res) => setDetect(res)}
          />
        ) : notLoggedIn ? (
          /* 数据根已找到、只是微信还没登录：不是路径问题，更不是「连接失败」 */
          <div className="wp-card wp-card--warn">
            <div className="wp-card-title">{PATH_SETUP.notLoggedIn.userMessage}</div>
            <div className="wp-card-note">下一步：{PATH_SETUP.notLoggedIn.nextAction}</div>
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void runDetect()} disabled={busy}>
                重新检测
              </button>
              <DiagnosticCopy />
            </div>
          </div>
        ) : (
          <div className="wp-card wp-card--warn">
            <div className="wp-card-title">{detect.reason?.userMessage ?? '暂时连不上微信'}</div>
            <div className="wp-card-note">下一步：{detect.reason?.nextAction ?? '复制诊断信息发给管理员'}</div>
            <div className="wp-card-actions">
              <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void runDetect()} disabled={busy}>
                重新检测
              </button>
              <DiagnosticCopy />
            </div>
          </div>
        )
      ) : (
        <div className="wp-muted">正在检测…</div>
      )}

      {available ? (
        <label className="wp-consent">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(e) => {
              setAccepted(e.target.checked);
              onAcceptRisk(e.target.checked);
            }}
          />
          <span>
            我知道读取本机微信记录可能违反微信的用户协议，存在账号风险；这只在我自己的电脑上使用，由我自己判断是否适合所在的群。
          </span>
        </label>
      ) : null}

      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>
          上一步
        </button>
        <button type="button" className="wp-btn wp-btn--ghost" onClick={() => void runDetect()} disabled={busy}>
          重新检测
        </button>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext} disabled={!canNext}>
          下一步
        </button>
      </div>
    </div>
  );
}
