import React, { useState } from 'react';
import type { WxDetect } from '../../ipc/contract';
import { WeChatConnection } from './WeChatConnection';

export interface StepWeChatProps {
  riskAccepted: boolean;
  onAcceptRisk: (accepted: boolean) => Promise<void>;
  onNext: () => void;
  onBack: () => void;
}

export function StepWeChat({ riskAccepted, onAcceptRisk, onNext, onBack }: StepWeChatProps): React.ReactElement {
  const [detect, setDetect] = useState<WxDetect | null>(null);
  const [pending, setPending] = useState<boolean | null>(null);
  return (
    <div className="wp-step">
      <h2 className="wp-step-title">连接电脑版微信</h2>
      <p className="wp-step-desc">先检查这台电脑能否读取群消息。只有电脑版微信时，你可以手动整理聊天记录。</p>
      <WeChatConnection onDetect={setDetect} onboarding />
      {detect?.available && (
        <label className="wp-consent">
          <input type="checkbox" checked={pending ?? riskAccepted} disabled={pending !== null} onChange={e => {
            const accepted = e.target.checked;
            setPending(accepted);
            void onAcceptRisk(accepted).finally(() => setPending(null));
          }}/>
          <span>我知道读取本机微信记录可能违反微信用户协议，存在账号风险。我只在自己的电脑上为有权使用的群开启读取。</span>
        </label>
      )}
      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>上一步</button>
        {!detect?.available && <span className="wp-card-note">登录微信并通过检测后，勾选读取授权即可继续。</span>}
        <button type="button" className="wp-btn wp-btn--primary"
          onClick={onNext} disabled={!detect?.available || pending !== null || !riskAccepted}>下一步</button>
      </div>
    </div>
  );
}
