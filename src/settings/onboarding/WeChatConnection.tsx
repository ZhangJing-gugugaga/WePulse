import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, CircleAlert, ClipboardPaste, LoaderCircle, RefreshCw } from 'lucide-react';
import { invokeCmd } from '../../ipc/client';
import type { WxDetect } from '../../ipc/contract';
import { formatDateTime } from '../../lib/format';
import { toAppError } from '../../lib/labels';
import { connectionStatus, detectionFacts, storageFailure } from './needsPathSetup';
import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import { PathSetupGuide } from './PathSetupGuide';

interface Props {
  onDetect: (result: WxDetect | null) => void;
  onboarding?: boolean;
}

/** 首次连接和日常设置共用检测、改路径和恢复状态。 */
export function WeChatConnection({ onDetect, onboarding }: Props): React.ReactElement {
  const [result, setResult] = useState<WxDetect | null>(null);
  const [busy, setBusy] = useState(true);
  const [slow, setSlow] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef(0);

  const check = useCallback(async (path?: string) => {
    const id = ++request.current;
    setBusy(true);
    setSlow(false);
    setError('');
    setSaveError('');
    setNotice('');
    setResult(null);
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
      const next = await invokeCmd('wx_detect', {}, 180_000);
      if (id !== request.current) return;
      setResult(next);
      setShowGuide(connectionStatus(next).action === 'guide');
      if (connectionStatus(next).action === 'continue') onDetect(next);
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

  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 3000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const state = result && connectionStatus(result);
  const available = state?.action === 'continue';
  const StatusIcon = busy ? LoaderCircle : available ? CheckCircle2 : CircleAlert;
  const diagnose = state?.action === 'diagnose';
  const offerImport = diagnose && (result?.reason?.code === 'WX_KEY_UNAVAILABLE' || (result?.accountCount ?? 0) > 1);
  const importMessages = () => window.dispatchEvent(new Event('wepulse:paste-chat'));
  return (
    <div className="wp-card wp-connection" aria-busy={busy}>
      <div className="wp-connection-summary" role="status" data-ready={available || busy}>
        <StatusIcon aria-hidden="true" size={21} className={busy ? 'wp-loading-icon' : ''} />
        <div>
          <h3>{busy ? '正在查找电脑版微信…' : state?.title ?? '尚未确认微信状态'}</h3>
          {notice && <p className="wp-connection-note">{notice}</p>}
          {busy && slow && <p>检测用时较长。可以先打开本机清单，稍后再回来。</p>}
          {!busy && <p>{state?.detail ?? (saveError ? '新位置未通过检查。请修改下方的位置，或重新检测原来的位置。' : error)}</p>}
          {!busy && result && (
            <div className="wp-connection-meta">
              {detectionFacts(result).map(fact => <span key={fact}>{fact}</span>)}
              {result.lastOkReadAt && <span>上次成功读取 {formatDateTime(result.lastOkReadAt)}</span>}
            </div>
          )}
        </div>
      </div>
      <div className="wp-card-actions">
        {offerImport && !busy && <button type="button" className="wp-btn wp-btn--primary" onClick={importMessages}>
          <ClipboardPaste aria-hidden="true" size={15}/>导入或粘贴群消息
        </button>}
        <button type="button" className={state?.action === 'retry' || error ? 'wp-btn wp-btn--primary' : 'wp-btn'}
          disabled={busy} onClick={() => void check()}><RefreshCw aria-hidden="true" size={14}/>重新检测</button>
        <button type="button" className="wp-btn wp-btn--ghost" aria-expanded={showGuide} disabled={busy}
          onClick={() => setShowGuide(!showGuide)}>
          {showGuide ? '收起图解' : '查看存储位置图解'}<ChevronDown aria-hidden="true" size={14}/>
        </button>
        {(diagnose || (onboarding && !available && !busy && state?.action !== 'guide')) &&
          <DiagnosticCopy variant={diagnose && !offerImport ? 'primary' : 'ghost'} />}
      </div>
      {offerImport && !busy && <p>仅在本机整理，勾选后加入清单。不会开启自动读取。</p>}
      {showGuide && <>
        {result?.storageRoot && <p className="wp-storage-current">当前检测位置 <bdi>{result.storageRoot}</bdi></p>}
        <PathSetupGuide busy={busy} onSave={path => void check(path)} error={saveError}
          resetError={() => setSaveError('')}/>
      </>}
      {(!onboarding || !available) && !offerImport && !busy && <div className="wp-paste-fallback">
        <button type="button" className="wp-btn wp-btn--ghost" onClick={importMessages}>
          <ClipboardPaste aria-hidden="true" size={15}/>导入或粘贴群消息
        </button>
        <span>仅在本机整理，勾选后加入清单。不会开启自动读取。</span>
      </div>}
    </div>
  );
}
