import { DiagnosticCopy } from '../../components/DiagnosticCopy';
import React, { useState } from 'react';
import { FolderOpen, Menu, Settings, Smartphone, UserRound } from 'lucide-react';
import { PATH_SETUP } from '../../lib/labels';
import { localPath, storagePathError } from './needsPathSetup';

interface Props {
  busy: boolean;
  error: string;
  onSave: (path: string) => void;
  resetError: () => void;
}

/** 用微信的两个实际入口示意操作，避免展示成员账号或真实路径。 */
export function PathSetupGuide({ busy, error, onSave, resetError }: Props): React.ReactElement {
  const [path, setPath] = useState('');
  const [problem, setProblem] = useState('');
  const [picking, setPicking] = useState(false);
  const update = (next: string) => {
    setProblem('');
    resetError();
    setPath(next);
  };
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || picking) return;
    const issue = storagePathError(path);
    if (issue) {
      setProblem(issue);
      return;
    }
    onSave(localPath(path));
  };
  const pick = async () => {
    setPicking(true);
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const result = await open({ directory: true, multiple: false, title: '选择微信的存储位置' });
      if (typeof result === 'string') update(result);
    } catch {
      setProblem('文件夹选择器暂时不可用。请从文件资源管理器地址栏复制位置，粘贴到下方。');
    } finally {
      setPicking(false);
    }
  };
  return (
    <div className="wp-pathguide">
      <div className="wp-path-steps">
        <div>
          <h4><span>1</span>点微信左下角的三横线</h4>
          <div className="wp-path-sketch" aria-hidden="true">
            <div className="wp-sketch-rail"><Smartphone aria-hidden="true" size={15}/><Menu aria-hidden="true" size={17}/></div>
            <div className="wp-sketch-menu">
              <span>锁定</span><span>意见反馈</span><strong><Settings aria-hidden="true" size={13}/>设置</strong>
            </div>
            <small>示意</small>
          </div>
          <p>打开电脑版微信并登录，在菜单底部点「设置」。</p>
        </div>
        <div>
          <h4><span>2</span>打开「账号与存储」</h4>
          <div className="wp-path-sketch" aria-hidden="true">
            <div className="wp-sketch-nav">
              <strong><UserRound aria-hidden="true" size={12}/>账号与存储</strong><span>通用</span><span>快捷键</span>
            </div>
            <div className="wp-sketch-storage">
              <span>存储空间</span>
              <span>存储位置</span>
              <b>D:\Documents\xwechat_…</b>
            </div>
            <small>示意</small>
          </div>
          <p>找到「存储位置」下的蓝色路径。无需点「更改」，也不用搬动文件。</p>
        </div>
      </div>
      <form onSubmit={save}>
        <label htmlFor="wp-storage"><span>3</span>回到 WePulse，选择同一文件夹并保存检测</label>
        <p id="wp-path-help">路径没显示全？点蓝色路径打开文件夹，按 <kbd>Alt + D</kbd>、<kbd>Ctrl + C</kbd> 复制完整位置，回到这里粘贴。</p>
        <div className="wp-path-row">
          <input id="wp-storage" className="wp-input" value={path} disabled={busy || picking}
            autoComplete="off" spellCheck={false} aria-describedby={problem || error ? 'wp-path-help wp-path-problem' : 'wp-path-help'}
            aria-invalid={!!(problem || error)} placeholder={PATH_SETUP.placeholder}
            onChange={e => update(e.target.value)} />
          <button type="button" className="wp-btn" disabled={picking || busy} onClick={() => void pick()}>
            <FolderOpen aria-hidden="true" size={15}/>{PATH_SETUP.pickFolder}
          </button>
          <button type="submit" className="wp-btn wp-btn--primary" disabled={busy || picking}>保存并检测</button>
        </div>
        {(problem || error) && <div id="wp-path-problem" className="wp-error" role="alert">{problem || error}</div>}
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--ghost" disabled={busy || picking}
            onClick={() => { update(''); onSave(''); }}>{PATH_SETUP.clear}</button>
          <span className="wp-card-note">仅在本机保存路径。更换位置不会开启读取。</span>
        </div>
      </form>
      <DiagnosticCopy />
    </div>
  );
}
