import React, { useState } from 'react';
import type { WxDetect } from '../../ipc/contract';
import { WeChatConnection } from './WeChatConnection';

export interface StepWeChatProps {
  riskAccepted: boolean;
  onAcceptRisk: (accepted: boolean) => void;
  onNext: () => void;
  onBack: () => void;
}

export function StepWeChat({ riskAccepted, onAcceptRisk, onNext, onBack }: StepWeChatProps): React.ReactElement {
  const [detect, setDetect] = useState<WxDetect | null>(null);
  return (
    <div className="wp-step">
      <h2 className="wp-step-title">连接电脑版微信</h2>
      <p className="wp-step-desc">先确认这台电脑上的微信账号和存储位置，稍后再选择要读取的群。</p>
      <WeChatConnection onDetect={setDetect} onboarding />
      {detect?.available && (
        <label className="wp-consent">
          <input type="checkbox" checked={riskAccepted} onChange={e => onAcceptRisk(e.target.checked)}/>
          <span>我知道读取本机微信记录可能违反微信用户协议，存在账号风险。我只在自己的电脑上为有权使用的群开启读取。</span>
        </label>
      )}
      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>上一步</button>
        {detect?.available && <button type="button" className="wp-btn wp-btn--primary"
          onClick={onNext} disabled={!riskAccepted}>下一步</button>}
      </div>
    </div>
  );
}
