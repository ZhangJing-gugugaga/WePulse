/**
 * 状态灯 + 可读文字。
 *
 * 胶囊只显示最高优先级的一项，展开后的顶栏可同时显示多个状态。
 */

import React from 'react';
import type { ConnState, Tone } from '../ipc/contract';
import { CONN_TEXT } from '../lib/labels';

export interface StatusLampProps {
  tone: Tone;
  /** 可读文字；不传则只显示灯 */
  text?: string;
  /** 读取中时灯呈呼吸态 */
  pulsing?: boolean;
  title?: string;
}

export function StatusLamp({ tone, text, pulsing = false, title }: StatusLampProps): React.ReactElement {
  const cls = ['wp-lamp', `wp-lamp--${tone}`, pulsing ? 'wp-lamp--pulse' : ''].filter(Boolean).join(' ');
  return (
    <span className="wp-lamp-wrap" title={title ?? text ?? ''}>
      <span className={cls} aria-hidden="true" />
      {text ? <span className="wp-lamp-text">{text}</span> : null}
    </span>
  );
}

export interface ConnLampProps {
  conn: ConnState;
  reading: boolean;
  paused: boolean;
  modelPending: number;
}

/** 顶栏连接状态：状态灯 + 日常用语 + 待分析数量 */
export function ConnLamp({ conn, reading, paused, modelPending }: ConnLampProps): React.ReactElement {
  const tone: Tone =
    conn === 'ok' ? 'neutral' : conn === 'balance' || conn === 'noKey' ? 'warn' : 'danger';
  return (
    <span className="wp-conn">
      <StatusLamp tone={tone} text={CONN_TEXT[conn]} pulsing={reading} />
      {reading ? <span className="wp-conn-extra">正在读取</span> : null}
      {modelPending > 0 ? <span className="wp-conn-extra">{modelPending} 条待分析</span> : null}
      {paused ? <span className="wp-conn-extra">已暂停提醒</span> : null}
    </span>
  );
}
