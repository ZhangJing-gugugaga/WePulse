import React, { useState } from 'react';
import { ArrowRight, Check, ChevronDown, Undo2, MousePointerClick, ListChecks } from 'lucide-react';

export function StepExample({ onNext }: { onNext: () => void }): React.ReactElement {
  // 引导示例只存在于本组件，不能写入用户清单或触发提醒。
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <div className="wp-step wp-welcome">
      <h2 className="wp-step-title">把要做的事，放在桌面上</h2>
      <p className="wp-step-desc">悬停灵动岛看一眼，点击打开常驻清单。清单首次出现在左上角，拖到顺手的位置，下次还能接着用。</p>
      <div className="wp-demo">
        <div className="wp-demo-label"><ListChecks aria-hidden="true" size={17}/> 示例待办 <span>仅供体验，不会保存</span></div>
        <div className="wp-demo-item">
          <button type="button" className="wp-demo-check" aria-label={done ? '撤销完成' : '完成示例'} aria-pressed={done} onClick={() => setDone(!done)}>{done && <Check aria-hidden="true" size={16}/>}</button>
          <button type="button" className="wp-demo-title" onClick={() => setOpen(!open)} aria-expanded={open}>
            <strong style={{textDecoration: done ? 'line-through' : 'none'}}>把新版报价单发给小陈</strong>
            <small>明天 10:00 前　 ·　 项目沟通群</small>
          </button>
          {done ? <button type="button" className="wp-demo-link" onClick={() => setDone(false)}><Undo2 aria-hidden="true" size={15}/> 撤销</button> :
            <button type="button" className="wp-demo-link" onClick={() => setOpen(!open)}>{open ? '收起' : '看原话'} <ChevronDown aria-hidden="true" size={14}/></button>}
        </div>
        {open && <blockquote><b>小陈 · 今天 16:20</b>明天上午十点前，麻烦把新版报价单发我一份。</blockquote>}
      </div>
      <p className="wp-demo-tip"><MousePointerClick aria-hidden="true" size={16}/>{done ? '点撤销，就能把它放回清单。' : '点标题查看原话，勾选左边的圆圈标记完成。'}</p>
      <div className="wp-step-actions"><span className="wp-card-note">本机清单无需连接微信。自动读取需先检测本机支持情况。</span><button type="button" className="wp-btn wp-btn--primary" onClick={onNext}>连接微信 <ArrowRight aria-hidden="true" size={16}/></button></div>
    </div>
  );
}
