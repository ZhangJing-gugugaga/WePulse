import type { GroupView } from '../../ipc/contract';

export function enabledForTasks(group: GroupView): boolean {
  return group.selected && !group.paused && group.policy !== 'paused' && group.policy !== 'intelOnly';
}

export function splitAliases(value: string): string[] {
  return [...new Set(value.split(/[、,，\s]+/).filter(Boolean))];
}

export function backfillGroupIds(groups: GroupView[], chosen: string[] | null): string[] {
  return groups.filter(group => enabledForTasks(group) && (!chosen || chosen.includes(group.id))).map(group => group.id);
}
