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
      <p className="wp-step-desc">先确认这台电脑能读到你的群消息。WePulse 只在你自己的电脑上只读查看，不会修改微信数据。暂时连不上也可以先手动记待办。</p>
      <WeChatConnection onDetect={setDetect} onboarding />
      {detect?.available && (
        <div className="wp-consent-block">
          <label className="wp-consent">
            <input type="checkbox" checked={pending ?? riskAccepted} disabled={pending !== null} onChange={e => {
              const accepted = e.target.checked;
              setPending(accepted);
              void onAcceptRisk(accepted).finally(() => setPending(null));
            }}/>
            <span>允许 WePulse 在本机读取我勾选的群聊和私聊（只看不改，随时可以关闭）</span>
          </label>
          <p className="wp-fine-print">本软件为个人效率辅助工具，与腾讯微信无官方关联。请在自己的电脑与你有权查看的会话上使用，并遵守微信的使用规则。</p>
        </div>
      )}
      <div className="wp-step-actions">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={onBack}>上一步</button>
        {!detect?.available && <span className="wp-card-note">登录微信并通过检测后，勾选上面的允许读取即可继续。</span>}
        <button type="button" className="wp-btn wp-btn--primary"
          onClick={onNext} disabled={!detect?.available || pending !== null || !riskAccepted}>下一步</button>
      </div>
    </div>
  );
}
