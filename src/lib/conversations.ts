import type { ConversationType, GroupView } from '../ipc/contract';

export type ChatFilter = 'all' | ConversationType;
export function chatKind(group: Pick<GroupView, 'id' | 'kind'>): ConversationType {
  return group.kind ?? (group.id.endsWith('@chatroom') ? 'group' : 'private');
}

export function filterChats(groups: GroupView[], filter: ChatFilter, keyword: string) {
  const query = keyword.trim().toLocaleLowerCase();
  return groups.filter(g => (filter === 'all' || chatKind(g) === filter)
    && g.name.toLocaleLowerCase().includes(query));
}
