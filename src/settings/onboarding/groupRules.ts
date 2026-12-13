import type { GroupView, GroupSelection, ReadStateView } from '../../ipc/contract';

export function enabledForTasks(group: GroupView): boolean {
  return group.selected && !group.paused && group.policy !== 'paused' && group.policy !== 'intelOnly';
}

export function splitAliases(value: string): string[] {
  return [...new Set(value.split(/[、,，\s]+/).filter(Boolean))];
}

export function backfillGroupIds(groups: GroupView[], chosen: string[] | null): string[] {
  return groups.filter(group => enabledForTasks(group) && (!chosen || chosen.includes(group.id))).map(group => group.id);
}

/** 群名可能重复。只给同名项显示短标识，不把完整群 ID 放到界面。 */
export function groupLabels(groups: GroupView[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const g of groups) counts.set(g.name.trim(), (counts.get(g.name.trim()) ?? 0) + 1);
  return new Map(groups.map(g => {
    const name = g.name.trim();
    const tail = g.id.replace(/@chatroom$/i, '').slice(-4);
    return [g.id, counts.get(name)! > 1 || !name ? (name || '未命名群') + ' · 尾号 ' + tail : name];
  }));
}

/** 只提交用户本次编辑过且仍在列表中的字段。 */
export function selectionChanges(groups: GroupView[], edits: Map<string, GroupSelection>): GroupSelection[] {
  return groups.flatMap(group => {
    const edit = edits.get(group.id);
    if (!edit) return [];
    const { groupId, selected, paused, policy, myAliases } = edit;
    if (groupId !== group.id) return [];
    const result: GroupSelection = { groupId };
    if (selected !== undefined && selected !== group.selected) result.selected = selected;
    if (paused !== undefined && paused !== group.paused) result.paused = paused;
    if (policy !== undefined && policy !== group.policy) result.policy = policy;
    if ((selected ?? group.selected) && myAliases && myAliases.join('、') !== group.myAliases.join('、')) result.myAliases = myAliases;
    return Object.keys(result).length > 1 ? [result] : [];
  });
}

/** 失败重试不回退到全部群，不能从旧轮次、未知状态或其他来源推断范围。 */
export function retryGroupIds(read: ReadStateView | null, runId: string | undefined, requested: string[], groups: GroupView[]): string[] {
  if (!read || read.trigger !== 'backfill' || read.running || !runId || read.runId !== runId) return [];
  const failed = new Set(read.perGroup.filter(g => g.phase === 'failed').map(g => g.groupId));
  return backfillGroupIds(groups, requested).filter(id => failed.has(id));
}
