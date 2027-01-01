import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatCompletionsUrl, matchPreset, requestUrl, SERVICE_PRESETS, hostOf } from '../../src/settings/sections/servicePresets.ts';
import { serviceChanges, validServiceAddress, verificationRequest } from '../../src/settings/sections/serviceSettings.ts';
import { activeCount, pickFocusItems } from '../../src/lib/focusPick.ts';
import { buildBridgeVars } from '../../src/skins/palette.ts';
import { contrastRatio, defaults, luminance, names, readable } from '../../src/skins/model.ts';
import type { TodoItem } from '../../src/ipc/contract.ts';
import type { PmStoreData } from '../../src/lib/pmMeta.ts';

function makeTodo(id: string, extra: Partial<TodoItem> = {}): TodoItem {
  return {
    id,
    title: '待办 ' + id,
    status: 'open',
    bucket: 'mine',
    ownerKind: 'me',
    priority: 'normal',
    urgency: 'normal',
    origin: 'chat',
    modelConfirmed: true,
    sources: [],
    messageChain: [],
    tags: [],
    pinnedNote: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...extra,
  } as unknown as TodoItem;
}

const emptyPm = { todos: {} } as unknown as PmStoreData;

test('密钥接口协议拼接与后端 chat/completions 规则一致，预设地址全部合法', () => {
  assert.equal(chatCompletionsUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.deepseek.com/v1///'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.moonshot.cn/v1/'), 'https://api.moonshot.cn/v1/chat/completions');
  assert.equal(matchPreset('https://api.deepseek.com/v1/', 'deepseek-chat')?.id, 'deepseek');
  assert.equal(matchPreset('https://custom.example.com/v1')?.id, undefined);
  assert.equal(hostOf('https://api.moonshot.cn/v1'), 'api.moonshot.cn');
  assert.ok(SERVICE_PRESETS.length >= 5);
  for (const p of SERVICE_PRESETS) {
    assert.ok(validServiceAddress(p.baseUrl), p.id + ' 的地址不合法');
    assert.ok(p.model.length > 0 && /(密钥|key)/i.test(p.keyHint), p.id + ' keyHint 需说明密钥');
    if (p.consoleUrl) assert.ok(p.consoleUrl.startsWith('https://'), p.id + ' 领密钥链接必须 https');
  }
});

test('Go 和本机代理预设指向各自的聊天接口，切换后重新确认授权', () => {
  for (const [id, baseUrl] of [['opencode-go', 'https://opencode.ai/inference/go/openai/v1'], ['cliproxyapi', 'http://127.0.0.1:8317/v1']] as const) {
    const preset = SERVICE_PRESETS.find(p => p.id === id)!;
    assert.equal(requestUrl(preset), baseUrl + '/chat/completions');
    assert.equal(matchPreset(baseUrl, 'my-model')?.id, id);
    const change = serviceChanges({baseUrl:'https://other.example/v1',model:'trial'},baseUrl,preset.model);
    assert.deepEqual(change.patch.privacy, {modelNoticeAccepted:false});
  }
});

test('协议选择决定实际地址、验证参数和旧服务授权，回环支持本机 HTTP', () => {
  const url = 'https://api.openai.com/v1';
  const saved = { baseUrl: url, model: 'same' };
  const next = serviceChanges(saved, url, 'same', 'responses');
  assert.ok(next.dirty);
  assert.deepEqual(next.patch.privacy, { modelNoticeAccepted: false });
  assert.equal(matchPreset(url, 'same', 'responses')?.id, 'openai-responses');
  assert.equal(requestUrl(next.patch.advanced), url + '/responses');
  assert.equal(requestUrl({...saved, protocol:'anthropic'}), url + '/messages');
  assert.equal(requestUrl({...saved, protocol:'gemini', model:'models/sample'}), url + '/models/sample:generateContent');
  assert.equal(verificationRequest(next.patch.advanced, '').protocol, 'responses');
  assert.ok(validServiceAddress('http://[::1]:10000/v1'));
  for (const invalid of ['http://example.invalid/v1','http://localhost.invalid',url+'/messages',url+'/responses/',url+'/chat/completions']) {
    assert.ok(!validServiceAddress(invalid));
  }
});

test('极简视图挑重点：排除已完成，逾期优先，先我的再补跟进，最多 6 条', () => {
  const items = [
    makeTodo('done-1', { status: 'done' }),
    makeTodo('mine-plain', { bucket: 'mine' }),
    ...Array.from({ length: 8 }, (_, i) => makeTodo('follow-' + i, { bucket: 'followUp', ownerKind: 'other' })),
    makeTodo('overdue-2h', { overdueMinutes: 120 } as Partial<TodoItem>),
    makeTodo('mine-urgent', { urgency: 'high' } as Partial<TodoItem>),
  ];
  const picked = pickFocusItems(items, emptyPm, 6);
  assert.equal(picked.length, 6);
  assert.equal(picked[0]!.id, 'overdue-2h');
  assert.ok(picked.every((t) => t.status !== 'done'));
  // 最多只有 3 条 mine 候选（overdue、mine-urgent、mine-plain），第 4 个开始由 followUp 补齐
  assert.equal(picked.filter((t) => t.bucket === 'mine').length, 3);
  assert.equal(activeCount(items), 11);
});

test('六套皮肤的桥接文字色对底色及卡片底色均达到 4.5 对比度，纸类绝不使用毛玻璃', () => {
  for (const skin of names) {
    for (let tone = 0; tone < 2; tone++) {
      const o = { ...defaults(skin), tone };
      const base = o.colors[tone]!.base;
      const light = luminance(base) > (skin === 'glass' ? 0.36 : 0.179);
      const fg = readable(base, light ? '#162932' : '#faf9f3');
      const vars = buildBridgeVars(skin, o, { base, accent: o.colors[tone]!.accent, fg, light });
      assert.ok(contrastRatio(base, vars['--wp-text-1']!) >= 4.5, `${skin} tone${tone} 主文字对比不足`);
      assert.ok(contrastRatio(base, vars['--wp-text-2']!) >= 4.5, `${skin} tone${tone} 次文字对比不足`);
      if (skin !== 'glass') {
        // 实色材质下卡片内文字也要求 ≥4.5
        const cardBg = vars['--wp-surface-2']!;
        assert.ok(contrastRatio(cardBg, vars['--wp-text-1']!) >= 4.5, `${skin} tone${tone} 卡片文字对比不足`);
        assert.equal(vars['--wp-title-glow'], 'none');
      }
    }
  }
});
