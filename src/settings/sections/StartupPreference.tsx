import React, { useCallback, useEffect, useRef, useState } from 'react';
import { tryInvoke, USE_MOCK } from '../../ipc/client';
import type { CommandResult } from '../../ipc/contract';

type Status = CommandResult<'startup_preference'>;

const notes: Record<Status, string> = {
  disabled: '仅对当前 Windows 用户生效。不会打开微信或更改消息读取设置。',
  enabled: '已添加到当前用户的启动项。退出 WePulse 后，下次登录仍会启动。',
  blocked: 'Windows 已禁用此启动项。可在系统设置的「应用 → 启动」中启用 WePulse，或在此取消登录启动。',
  unconfirmed: '启动项已登记，暂时无法确认系统是否允许启动。请在 Windows 设置的「应用 → 启动」中查看。',
  conflict: '同名启动项指向其他程序或版本，已保留原设置。若是旧版，请先在旧版中关闭登录启动，再回来检查。',
};

export function StartupPreference(): React.ReactElement {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const sync = useCallback(async (enabled?: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await tryInvoke('startup_preference', enabled == null ? {} : { enabled });
      if (response.ok) {
        setStatus(response.data);
        return;
      }
      setError(response.error.userMessage + response.error.nextAction);
      // 超时也可能已经写入，只回读，不自动重复开关。
      const current = enabled == null ? response : await tryInvoke('startup_preference', {});
      setStatus(current.ok ? current.data : undefined);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const refresh = () => void sync();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [sync]);

  const registered = status === 'enabled' || status === 'blocked' || status === 'unconfirmed';
  return (
    <div className="wp-card" aria-busy={busy}>
      <div className="wp-card-title">登录启动</div>
      <label className="wp-switch">
        <input
          type="checkbox"
          checked={registered}
          disabled={busy || !status || status === 'conflict'}
          aria-describedby="wp-startup-note"
          onChange={e => void sync(e.target.checked)}
        />
        <span>登录 Windows 时启动 WePulse</span>
      </label>
      <p id="wp-startup-note" className="wp-card-note" role="status">
        {USE_MOCK && '仅供预览，不会更改 Windows。'}
        {status ? notes[status] : busy ? '正在检查启动项…' : '启动状态未知。'}
      </p>
      {error && <div className="wp-error" role="alert">{error}</div>}
      {(error || status === 'conflict' || status === 'blocked' || status === 'unconfirmed') && (
        <button type="button" className="wp-btn" disabled={busy} onClick={() => void sync()}>
          重新检查
        </button>
      )}
    </div>
  );
}
