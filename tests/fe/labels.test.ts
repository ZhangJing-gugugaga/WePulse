/**
 * 用户可见文案禁用术语断言（T05 验收第 3 项）。
 *
 * 禁用词（设计文档 9.5）：模型、Token、API、数据库、SQLite、进程、端口、解密、DPAPI、AES。
 * 「密钥」允许。
 *
 * 检查范围：`src/lib/labels.ts` 导出的全部字符串（用户可见文案的一处维护点）。
 * 组件内的散落文案另由 grep 复核（见 README 的「文案自检」）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as labels from '../../src/lib/labels.ts';

const FORBIDDEN = [
  '模型',
  'Token',
  'token',
  'API',
  '数据库',
  'SQLite',
  'sqlite',
  '进程',
  '端口',
  '解密',
  'DPAPI',
  'AES',
  'aes',
];

/** 收集对象里所有字符串值（含数组元素） */
function collectStrings(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === 'string') {
    out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectStrings(v, `${path}[${i}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    Object.entries(value as Record<string, unknown>).forEach(([k, v]) => {
      collectStrings(v, `${path}.${k}`, out);
    });
  }
}

test('labels.ts 的用户可见文案不含技术术语', () => {
  const collected: { path: string; text: string }[] = [];
  Object.entries(labels).forEach(([name, value]) => {
    if (typeof value === 'function') return;
    collectStrings(value, name, collected);
  });

  assert.ok(collected.length > 50, `应收集到足够多的文案，实际 ${collected.length} 条`);

  const hits: string[] = [];
  collected.forEach(({ path, text }) => {
    FORBIDDEN.forEach((word) => {
      if (text.includes(word)) {
        hits.push(`${path} 含「${word}」：${text}`);
      }
    });
  });

  assert.deepEqual(hits, [], `发现禁用术语：\n${hits.join('\n')}`);
});

test('每个错误码都有日常用语与唯一下一步，且不重复', () => {
  const entries = Object.entries(labels.ERR_TEXT);
  assert.ok(entries.length >= 20, '错误码表应覆盖设计文档 5.3 的全部码');

  const messages = new Set<string>();
  const actions = new Set<string>();
  entries.forEach(([code, text]) => {
    assert.ok(text.userMessage.length > 0, `${code} 缺日常用语`);
    assert.ok(text.nextAction.length > 0, `${code} 缺唯一下一步`);
    assert.ok(!messages.has(text.userMessage), `${code} 的日常用语与其它码重复`);
    messages.add(text.userMessage);
    actions.add(text.nextAction);
  });
});

test('密钥测试四种结果各有独立文案与唯一下一步', () => {
  const kinds = ['ok', 'auth', 'balance', 'network'] as const;
  const messages = new Set<string>();
  const actions = new Set<string>();
  kinds.forEach((k) => {
    const t = labels.KEY_TEST_TEXT[k];
    assert.ok(t.message.length > 0, `${k} 缺文案`);
    assert.ok(t.nextAction.length > 0, `${k} 缺下一步`);
    messages.add(t.message);
    actions.add(t.nextAction);
  });
  assert.equal(messages.size, kinds.length, '四种结果的文案必须互不相同');
  assert.equal(actions.size, kinds.length, '四种结果的下一步必须互不相同');
  assert.equal(labels.KEY_TEST_TEXT.ok.message, '可以使用');
  assert.equal(labels.KEY_TEST_TEXT.auth.message, '密钥不对');
  assert.equal(labels.KEY_TEST_TEXT.balance.message, '余额不足');
  assert.equal(labels.KEY_TEST_TEXT.network.message, '网络不通');
});

test('密钥来源三态各有独立文案，且只报来源不含密钥字符', () => {
  const sources = ['env', 'dpapi', 'none'] as const;
  const statuses = new Set<string>();
  sources.forEach((s) => {
    const t = labels.KEY_SOURCE_TEXT[s];
    assert.ok(t.status.length > 0, `${s} 缺状态文案`);
    assert.ok(t.hint.length > 0, `${s} 缺说明`);
    statuses.add(t.status);
  });
  assert.equal(statuses.size, sources.length, '三种来源的状态文案必须互不相同');
  assert.equal(labels.KEY_SOURCE_TEXT.env.status, '当前使用开发环境注入的密钥');
  assert.equal(labels.KEY_SOURCE_TEXT.dpapi.status, '已保存');
  assert.equal(labels.KEY_SOURCE_TEXT.none.status, '还没有填写密钥');
  // none 的唯一入口：粘贴密钥 → 测试
  assert.ok(labels.KEY_SOURCE_TEXT.none.hint.includes('粘贴'));
  assert.ok(labels.KEY_SOURCE_TEXT.none.hint.includes('测试'));
  // 三态文案里不得出现任何形似密钥的片段
  sources.forEach((s) => {
    const { status, hint } = labels.KEY_SOURCE_TEXT[s];
    assert.ok(!/sk-[A-Za-z0-9]/.test(status + hint), `${s} 文案里出现了形似密钥的片段`);
  });
});

test('toAppError 对未知异常给出日常用语兜底', () => {
  const fromAppError = labels.toAppError({
    code: 'WX_NOT_LOGGED_IN',
    userMessage: '请先打开并登录电脑版微信',
    nextAction: '登录后点「重新检测」',
    retryable: false,
  });
  assert.equal(fromAppError.code, 'WX_NOT_LOGGED_IN');

  const fromError = labels.toAppError(new Error('boom'));
  assert.equal(fromError.code, 'UNKNOWN');
  assert.ok(fromError.userMessage.length > 0);
  assert.ok(fromError.nextAction.length > 0);

  const fromString = labels.toAppError('weird');
  assert.equal(fromString.code, 'UNKNOWN');
});
