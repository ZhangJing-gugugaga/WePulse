import React, { useState } from 'react';
import { ArrowRight, Check, ChevronDown, ListChecks, MousePointerClick, Undo2 } from 'lucide-react';
import { saveAppearance, useAppearance } from '../../skins/appearance';
import { useCompletion } from '../../skins/useCompletion';

export function StepExample({ onNext }: { onNext: () => void }): React.ReactElement {
  // 引导示例与正式清单共用同一套完成手势，杜绝「引导教单击、正式却要长按」的割裂感。
  const prefs = useAppearance();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [briefTip, setBriefTip] = useState(false);

  const gesture = useCompletion(
    done,
    () => {
      setDone(true);
      setBriefTip(false);
    },
    () => setBriefTip(true),
  );

  const methodHint =
    prefs.method === 'hold'
      ? `按住左侧勾选框 ${prefs.hold / 1000} 秒，提前松开可取消`
      : prefs.method === 'swipe'
        ? '横划标题标记完成，点标题查看原话'
        : '点左侧勾选框完成，点标题看原话';

  return (
    <div className="wp-step wp-welcome">
      <h2 className="wp-step-title">把要做的事，放在桌面上</h2>
      <p className="wp-step-desc">
        点灵动岛打开清单。试着查看下面的聊天原话，再完成这条待办。
      </p>
      <div className="wp-demo">
        <div className="wp-demo-label">
          <ListChecks aria-hidden="true" size={17} /> 示例待办 <span>仅供体验，不会保存</span>
        </div>
        <div className="wp-demo-item wp-live-row" data-completing={gesture.completing ? 'true' : undefined}>
          <button
            type="button"
            className={`wp-check ${done ? 'wp-check--on' : ''}`}
            aria-label={done ? '撤销完成' : prefs.method === 'hold' ? '长按完成示例' : '完成示例'}
            aria-pressed={done}
            {...gesture.check}
            onClick={(e) => {
              e.stopPropagation();
              if (gesture.shouldIgnoreCheckClick(e)) return;
              if (done) {
                setDone(false);
                return;
              }
              if (gesture.method !== 'hold' || e.detail === 0) gesture.finish();
            }}
          >
            <span className="wp-check-box" aria-hidden="true">
              <Check aria-hidden="true" size={13} strokeWidth={3} />
            </span>
          </button>
          <button
            type="button"
            ref={gesture.title}
            className="wp-demo-title wp-row-title"
            {...gesture.swipe}
            onClick={() => {
              if (!gesture.suppress.current) setOpen(!open);
              gesture.suppress.current = false;
            }}
            aria-expanded={open}
          >
            <span style={{ textDecoration: done ? 'line-through' : 'none', fontWeight: 600 }}>
              把新版报价单发给小陈
            </span>
            <small className="wp-live-row-sub">项目推进群 · 阿远负责 · 明天 10:00 前</small>
          </button>
          {done ? (
            <button type="button" className="wp-demo-link" onClick={() => setDone(false)}>
              <Undo2 aria-hidden="true" size={15} /> 撤销
            </button>
          ) : (
            <button type="button" className="wp-demo-link" onClick={() => setOpen(!open)}>
              {open ? '收起' : '看原话'} <ChevronDown aria-hidden="true" size={14} />
            </button>
          )}
        </div>
        {open && (
          <div className="wp-demo-quote">
            <div className="wp-quote-head">
              <span className="wp-quote-sender">小陈</span>
              <span className="wp-quote-time">今天 16:20</span>
            </div>
            <div className="wp-quote-body">明天上午十点前，麻烦把新版报价单发我一份。</div>
          </div>
        )}
      </div>

      <div className="wp-demo-foot">
        <p className="wp-demo-tip">
          <MousePointerClick aria-hidden="true" size={16} />
          {done
            ? '点撤销可放回清单，日常也能用 Ctrl+Z'
            : briefTip
              ? `再按久一点，按住 ${prefs.hold / 1000} 秒即可完成`
              : methodHint}
        </p>
        <div className="wp-segmented" role="group" aria-label="完成手势偏好">
          {([['click', '单击完成'], ['hold', '长按完成'], ['swipe', '横划标题']] as const).map(([method, label]) => (
            <button
              key={method}
              type="button"
              aria-pressed={prefs.method === method}
              onClick={() => {
                saveAppearance({ ...prefs, method });
                setBriefTip(false);
                setDone(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="wp-step-actions">
        <span className="wp-card-note">连接微信后，可让 AI 从勾选的会话里找待办。</span>
        <button type="button" className="wp-btn wp-btn--primary" onClick={onNext}>
          连接微信 <ArrowRight aria-hidden="true" size={16} />
        </button>
      </div>
    </div>
  );
}
