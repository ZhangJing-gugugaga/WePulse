import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, CircleHelp, ClipboardPaste, LoaderCircle, RefreshCw } from 'lucide-react';
import { invokeCmd } from '../../ipc/client';
import type { WxDetect } from '../../ipc/contract';
import { formatDateTime } from '../../lib/format';
import { toAppError } from '../../lib/labels';
import { connectionStatus, storageFailure } from './needsPathSetup';
import { PathSetupGuide } from './PathSetupGuide';

interface Props {
  onDetect: (result: WxDetect | null) => void;
  onboarding?: boolean;
}

/** 首次连接和日常设置共用检测、改路径和恢复状态。 */
export function WeChatConnection({ onDetect, onboarding }: Props): React.ReactElement {
  const [result, setResult] = useState<WxDetect | null>(null);
  const [busy, setBusy] = useState(true);
  const [showGuide, setShowGuide] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef(0);

  const check = useCallback(async (path?: string) => {
    const id = ++request.current;
    setBusy(true);
    setError('');
    setSaveError('');
    setNotice('');
    onDetect(null);
    try {
      if (path !== undefined) {
        try {
          await invokeCmd('wx_set_storage_root', { path });
        } catch (e) {
          if (id === request.current) setSaveError(storageFailure(toAppError(e).code));
          return;
        }
        if (id !== request.current) return;
        setNotice(path ? '位置已保存在本机' : '已恢复自动查找');
      }
      const next = await invokeCmd('wx_detect', {});
      if (id !== request.current) return;
      setResult(next);
      setShowGuide(connectionStatus(next).action === 'guide');
      onDetect(next);
    } catch {
      if (id !== request.current) return;
      setResult(null);
      setError('检测暂时没有完成。请确认微信已启动，再点「重新检测」。');
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, [onDetect]);

  useEffect(() => {
    void check();
    return () => { request.current++; };
  }, [check]);

  const state = result && connectionStatus(result);
  const available = !!result?.available;
  const StatusIcon = busy ? LoaderCircle : available ? CheckCircle2 : CircleHelp;
  return (
    <div className="wp-card wp-connection" aria-busy={busy}>
      <div className="wp-connection-summary" role="status">
        <StatusIcon size={21} className={busy ? 'wp-loading-icon' : ''} />
        <div>
          <h3>{busy ? '正在查找电脑版微信…' : state?.title ?? '尚未确认微信状态'}</h3>
          {notice && <p className="wp-connection-note">{notice}</p>}
          {!busy && <p>{state?.detail ?? error}</p>}
          {!busy && result && (
            <div className="wp-connection-meta">
              {result.accountMasked && <span>账号 {result.accountMasked}</span>}
              {result.wxVersion && <span>微信 {result.wxVersion}</span>}
              {result.lastOkReadAt && <span>上次成功读取 {formatDateTime(result.lastOkReadAt)}</span>}
            </div>
          )}
        </div>
      </div>
      <div className="wp-card-actions">
        <button type="button" className={state?.action === 'retry' || error ? 'wp-btn wp-btn--primary' : 'wp-btn'}
          disabled={busy} onClick={() => void check()}><RefreshCw size={14}/>重新检测</button>
        <button type="button" className="wp-btn wp-btn--ghost" aria-expanded={showGuide} disabled={busy}
          onClick={() => setShowGuide(!showGuide)}>
          {showGuide ? '收起图解' : '查看存储位置图解'}<ChevronDown size={14}/>
        </button>
      </div>
      {showGuide && <>
        {result?.storageRoot && <p className="wp-storage-current">当前检测位置 <bdi>{result.storageRoot}</bdi></p>}
        <PathSetupGuide busy={busy} onSave={path => void check(path)} error={saveError}
          resetError={() => setSaveError('')}/>
      </>}
      {(!onboarding || !available) && !busy && <div className="wp-paste-fallback">
        <button type="button" className={state?.action === 'diagnose' ? 'wp-btn wp-btn--primary' : 'wp-btn'} onClick={() => window.dispatchEvent(new Event('wepulse:paste-chat'))}>
          <ClipboardPaste size={15}/>粘贴群消息
        </button>
        <span>在本机整理待办，勾选确认后加入清单。</span>
      </div>}
    </div>
  );
}
