import type { GroupView, MsgItem } from '../ipc/contract';
import type { AssistantForget, AssistantRequest, AssistantScope, AssistantState, AssistantTurn } from './assistantTypes';

const history = new Map<string, AssistantTurn[]>();
let calls = 0;

/** 只演示选范围、记忆和原话定位，浏览器不连接任何模型。 */
export function mockAssistant(cmd: string, args: unknown, groups: GroupView[], messages: MsgItem[]): AssistantState {
  const input = args as { scope?: AssistantScope; request?: AssistantForget | AssistantRequest };
  const request = input.request;
  const scope = request?.scope ?? input.scope!;
  const active = new Set(groups.filter(g => g.selected && !g.paused && !['paused', 'intelOnly'].includes(g.policy)).map(g => g.id));
  const key = JSON.stringify(scope);
  const ok = (s: AssistantScope) => s.groupIds.length > 0 && s.groupIds.every(id => active.has(id));
  if (!ok(scope) || (request && request.ticket !== key)) throw { code: 'CANCELLED', userMessage: '请重新选择会话' };
  const rows = messages.filter(m => {
    const day = m.sentAtLocal.slice(0, 10);
    return scope.groupIds.includes(m.groupId) && !m.withdrawn && !m.isSystem && m.textDecoded
      && m.text && day >= scope.from && day <= scope.to && m.text.toLowerCase().includes(scope.keyword.toLowerCase());
  });
  if (cmd === 'assistant_forget' && request && 'all' in request) {
    if (request.all) history.clear();
    else history.delete(key);
  }
  let turns = history.get(key) || [];
  if (turns.some(t => t.points.some(p => p.ids.some(id => !rows.some(m => m.id === id))))) {
    history.delete(key);
    turns = [];
  }
  if (cmd === 'assistant_ask' && request && 'consent' in request) {
    if (!request.consent || !rows.length) throw { code: 'INVALID_ARG', userMessage: '请选择有聊天文字的范围并确认发送' };
    const turn: AssistantTurn = {
      question: request.question, model: '本机示例', at: new Date().toISOString(),
      points: rows.slice(0, 3).map(m => ({ text: (m.senderName || '成员') + ' 提到「' + m.text + '」', ids: [m.id] })),
      total: rows.length, used: Math.min(rows.length, 3), compressed: rows.length > 3,
      tokens: 0, attempts: 1,
    };
    turns = [...turns, turn].slice(-12);
    if (request.remember) {
      history.delete(key);
      history.set(key, turns);
      if (history.size > 20) history.delete(history.keys().next().value!);
    }
    calls++;
  }
  return {
    turns, ticket: key, total: rows.length, maxMessages: 40,
    recent: Array.from(history.keys()).reverse().map(s => JSON.parse(s) as AssistantScope).filter(ok),
    todayCalls: calls, monthCalls: calls, dayLimit: null, monthLimit: null,
    model: '本机示例', retries: 0, blocked: null,
  };
}
