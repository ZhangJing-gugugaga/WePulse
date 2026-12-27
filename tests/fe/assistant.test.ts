import assert from 'node:assert/strict';
import test from 'node:test';
import { mockAssistant } from '../../src/library/assistantMock.ts';
import type { GroupView, MsgItem } from '../../src/ipc/contract.ts';
import type { AssistantScope } from '../../src/library/assistantTypes.ts';

const groups = ['team@chatroom','private'].map((id): GroupView => ({
  id, name: id, selected: true, paused: false, policy: 'all', myAliases: [],
}));
const row: MsgItem = {
  id: 1, groupId: 'team@chatroom', text: '讨论预算', sentAtLocal: '2026-01-12T09:00:00+08:00',
  isSystem: false, textDecoded: true, withdrawn: false, hasTodo: false,
};
const rows = [row, { ...row, id: 2, groupId: 'private' }, { ...row, id: 3, isSystem: true },
  { ...row, id: 4, withdrawn: true }, { ...row, id: 5, sentAtLocal: '2026-01-11T17:00:00+08:00' }];
const scope: AssistantScope = { groupIds: ['team@chatroom'], from: '2026-01-12', to: '2026-01-12', keyword: '预算' };

test('助手示例按会话、日期、关键词过滤，先确认再定位原话', () => {
  const initial = mockAssistant('assistant_open', { scope }, groups, rows);
  assert.equal(initial.total, 1);
  const request = { scope, ticket: initial.ticket, consent: false, question: '预算呢？', remember: false };
  assert.throws(() => mockAssistant('assistant_ask', { request }, groups, rows));
  request.consent = true;
  const result = mockAssistant('assistant_ask', { request }, groups, rows);
  assert.deepEqual(result.turns[0].points[0].ids, [1]);
  assert.deepEqual(mockAssistant('assistant_open', { scope }, groups, rows).turns, []);
  assert.equal(mockAssistant('assistant_open', { scope: { ...scope, keyword: '排期' } }, groups, rows).total, 0);
});

test('助手示例记忆不跨范围，取消勾选不显示，清除后不恢复', () => {
  const initial = mockAssistant('assistant_open', { scope }, groups, rows);
  const request = { scope, ticket: initial.ticket, consent: true, question: '请总结', remember: true };
  mockAssistant('assistant_ask', { request }, groups, rows);
  const other = { ...scope, groupIds: ['private'] };
  assert.equal(mockAssistant('assistant_open', { scope: other }, groups, rows).turns.length, 0);
  assert.equal(mockAssistant('assistant_open', { scope: other }, groups.slice(1), rows).recent.length, 0);
  assert.throws(() => mockAssistant('assistant_open', { scope }, groups.slice(1), rows));
  assert.throws(() => mockAssistant('assistant_ask', { request }, [{ ...groups[0], policy: 'intelOnly' }], rows));
  assert.equal(mockAssistant('assistant_open', { scope }, groups, rows).turns.length, 1);
  const cleared = mockAssistant('assistant_forget', { request: { scope, ticket: initial.ticket, all: true } }, groups, rows);
  assert.deepEqual(cleared.recent, []);
  assert.deepEqual(cleared.turns, []);
});
