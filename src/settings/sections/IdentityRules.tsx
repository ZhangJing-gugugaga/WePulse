/**
 * 设置 · 身份与规则：本人昵称、忽略规则可撤回。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfigView, RejectRuleKind, RejectRuleView } from '../../ipc/contract';
import { invokeCmd } from '../../ipc/client';
import { toAppError, UI } from '../../lib/labels';
import { splitAliases } from '../onboarding/groupRules';
import { formatDateTime } from '../../lib/format';

export interface IdentityRulesProps {
  cfg: ConfigView;
  onChanged: () => Promise<void>;
}

const KIND_LABEL: Record<RejectRuleKind, string> = {
  not_mine_msg: '这条不是我的任务',
  not_mine_pattern: '这类不是我的任务',
  ignore_kind: '忽略此类',
  transfer_out: '已转派给他人',
};

const SCOPE_LABEL: Record<RejectRuleView['scope'], string> = {
  single: '只对这一条',
  group: '只在这个群',
  account: '全部群',
};

export function IdentityRules({ cfg, onChanged }: IdentityRulesProps): React.ReactElement {
  const [aliasDraft, setAliasDraft] = useState(cfg.identity.myAliases.join('、'));
  const [rules, setRules] = useState<RejectRuleView[]>([]);
  const [ruleError, setRuleError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const version = useRef(0);
  const [error, setError] = useState('');
  const [tip, setTip] = useState('');

  const loadRules = useCallback(async () => {
    const id = ++version.current;
    setLoading(true);
    setRuleError('');
    try {
      const res = await invokeCmd('rules_list', {});
      if (id === version.current) setRules(res.items);
    } catch (e) {
      if (id === version.current) setRuleError(toAppError(e).userMessage);
    } finally { if (id === version.current) setLoading(false); }
  }, []);

  useEffect(() => {
    void loadRules();
    const refresh = () => void loadRules();
    window.addEventListener('focus', refresh);
    return () => { version.current++; window.removeEventListener('focus', refresh); };
  }, [loadRules]);

  const saveAliases = async (): Promise<void> => {
    const aliases = splitAliases(aliasDraft);
    setSaving(true);
    setError('');
    setTip('');
    try {
      await invokeCmd('cfg_patch', { patch: { identity: { myAliases: aliases } } });
      setAliasDraft(aliases.join('、'));
      setTip('称呼已保存');
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally { setSaving(false); }
  };

  const revoke = async (ruleId: string): Promise<void> => {
    setRevoking(true);
    setTip('');
    try {
      await invokeCmd('todo_revoke_rule', { ruleId });
      setError('');
      setTip('已撤销规则，之后将重新判断这类事项。');
      await loadRules();
      await onChanged();
    } catch (e) {
      setError(toAppError(e).userMessage);
    } finally { setRevoking(false); }
  };

  return (
    <section className="wp-section">
      <h2 className="wp-section-title">昵称与规则</h2>
      <p className="wp-section-sub">告诉我别人怎么称呼你，以及哪些事不用再提醒。</p>
      {error ? <div className="wp-error" role="alert">{error}</div> : null}
      {tip ? <div className="wp-banner wp-banner--neutral" role="status">{tip}</div> : null}

      <div className="wp-card">
        <div className="wp-card-title">{UI.myNickname}</div>
        <p className="wp-card-note">同事在群里 @ 你或喊你名字时，AI 才知道这事是找你的。有几个常用叫法就用顿号隔开，例如「阿远、张敬」。每个群单独的叫法可以在「微信与群聊」里填。</p>
        <label className="wp-field">
          <span className="wp-field-label">别人在群里怎么叫我</span>
          <input className="wp-input" disabled={saving} value={aliasDraft} onChange={(e) => { setTip(''); setAliasDraft(e.target.value); }} />
        </label>
        <div className="wp-card-actions">
          <button type="button" className="wp-btn wp-btn--primary" disabled={saving} onClick={() => void saveAliases()}>
            保存称呼
          </button>
        </div>
      </div>

      <div className="wp-card">
        <div className="wp-card-title">不再提醒的事项</div>
        <p className="wp-card-note">你在清单里标过「不是我的事」或「忽略此类」后，我会记住并跳过同类消息。如果标错了，点「撤销」就能恢复。</p>
        {ruleError ? <div className="wp-error" role="alert">{ruleError} <button type="button" className="wp-btn" onClick={() => void loadRules()}>重新加载规则</button></div>
          : loading ? <p role="status" className="wp-muted">正在加载规则…</p> : rules.length === 0 ? (
          <div className="wp-muted">还没有规则。在清单里点「非我任务」或「忽略此类」后会出现在这里。</div>
        ) : (
          <ul className="wp-rule-list">
            {rules.map((r) => (
              <li key={r.id} className="wp-rule-item">
                <span className="wp-rule-main">
                  {KIND_LABEL[r.kind]}
                  {r.groupName ? `（${r.groupName}）` : ''}
                  <span className="wp-rule-scope">{SCOPE_LABEL[r.scope]}</span>
                  {r.pattern && r.scope !== 'single' && <span>匹配「{r.pattern}」</span>}
                  <span className="wp-rule-time">{formatDateTime(r.createdAt)}</span>
                </span>
                {r.revokedAt ? <span className="wp-tag wp-tag--muted">已撤销 · {formatDateTime(r.revokedAt)}</span> :
                <button type="button" disabled={revoking} className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => void revoke(r.id)}>
                  {UI.revokeRule}
                </button>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
