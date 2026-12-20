/**
 * 首次引导启动编排 + 路径配置指引的纯函数单测。
 *
 * 断言来源：
 * - 真机反馈「运行后 0 指引」→ 首次运行必须自动打开设置窗口；引导完成后不再自动弹。
 * - 真机反馈「只能看见连接失败」→ 找不到数据位置时必须走路径指引，且每个失败态都有下一步。
 * - 文案纪律：用户可见文案零技术术语（设计文档 9.5）。
 *
 * 运行：`npm run test:fe`
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as labels from '../../src/lib/labels.ts';
import { isOnboardDone, shouldAutoOpenSettings, settingsEntry } from '../../src/island/onboardingLogic.ts';
import { needsPathSetup, isNotLoggedInYet } from '../../src/settings/onboarding/needsPathSetup.ts';
import type { WxDetect } from '../../src/ipc/contract.ts';

/** 用户可见文案禁用词（设计文档 9.5 + 本轮新增的路径指引相关禁用词） */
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
  'ini',
  '注册表',
];

function detectOf(over: Partial<WxDetect> = {}): WxDetect {
  return { available: false, hasLocalRecord: false, needPathSetup: false, ...over };
}

// ---------------------------------------------------------------------------
// 任务 A：首次启动自动进入引导
// ---------------------------------------------------------------------------

test('首次运行（firstRun=true）必须自动打开设置窗口', () => {
  assert.equal(shouldAutoOpenSettings({ firstRun: true }, { onboardStep: 0, onboardDone: false }), true);
  // 即便已经做到第 3 步，只要没完成且是首次运行，也要把设置窗口打开
  assert.equal(shouldAutoOpenSettings({ firstRun: true }, { onboardStep: 3, onboardDone: false }), true);
});

test('引导停在第 1 步（onboardStep=0 且未完成）也自动打开', () => {
  assert.equal(shouldAutoOpenSettings({ firstRun: false }, { onboardStep: 0, onboardDone: false }), true);
});

test('引导做到中途（非 0 步）不自动弹窗，避免打断', () => {
  assert.equal(shouldAutoOpenSettings({ firstRun: false }, { onboardStep: 2, onboardDone: false }), false);
});

test('引导完成后永不自动弹设置窗', () => {
  assert.equal(shouldAutoOpenSettings({ firstRun: true }, { onboardStep: 5, onboardDone: true }), false);
  assert.equal(shouldAutoOpenSettings({ firstRun: false }, { onboardStep: 5, onboardDone: true }), false);
  assert.equal(isOnboardDone({ onboardDone: true }), true);
  assert.equal(isOnboardDone({ onboardDone: false }), false);
  assert.equal(isOnboardDone(null), false);
});

test('拿不到信息时不自动弹窗（不打扰成员）', () => {
  assert.equal(shouldAutoOpenSettings(null, null), false);
  assert.equal(shouldAutoOpenSettings(undefined, undefined), false);
});

test('选择本机清单后即使引导未完成也不用自动打开', () => {
  assert.equal(shouldAutoOpenSettings({firstRun:true}, {localList:true, onboardStep:0}), false);
});

test('引导入口文案是日常用语且可跳过', () => {
  assert.match(labels.ONBOARD_ENTRY.capsule, /继续设置/);
  assert.match(labels.ONBOARD_ENTRY.panelAction, /继续设置/);
  assert.ok(labels.ONBOARD_ENTRY.panelDismiss.length > 0, '入口必须可跳过');
});

// ---------------------------------------------------------------------------
// 任务 B：路径配置指引取代「连接失败」
// ---------------------------------------------------------------------------

test('后端给 needPathSetup=true 时走路径指引', () => {
  assert.equal(needsPathSetup(detectOf({ needPathSetup: true })), true);
});

test('needPathSetup=false 时一律不走路径指引（以字段为准，不再用微信版本猜）', () => {
  // 数据根找到了但没登录：微信版本有值，但后端明确说不需要配路径
  assert.equal(needsPathSetup(detectOf({ wxVersion: '4.2.0.53', needPathSetup: false })), false);
  assert.equal(needsPathSetup(detectOf({ wxVersion: '4.2.0.53', needPathSetup: true })), true);
});

test('老版本后端缺字段时才用「装了微信但连不上」兜底', () => {
  const legacy = { available: false, hasLocalRecord: false, wxVersion: '4.2.0.53' } as WxDetect;
  assert.equal(needsPathSetup(legacy), true);
  const legacyNoWx = { available: false, hasLocalRecord: false } as WxDetect;
  assert.equal(needsPathSetup(legacyNoWx), false);
});

test('数据根已找到但未登录：引导登录，既不是路径问题也不是「连接失败」', () => {
  const d = detectOf({
    needPathSetup: false,
    storageRoot: 'D:\\WeChat_files\\Documents\\xwechat_files',
    reason: { code: 'WX_NOT_LOGGED_IN', userMessage: '请先打开并登录电脑版微信', nextAction: '登录后点「重新检测」', retryable: false },
  });
  assert.equal(isNotLoggedInYet(d), true);
  assert.equal(needsPathSetup(d), false);
  // 可用时 / 需要配路径时 / 其它错误码时都不算
  assert.equal(isNotLoggedInYet(detectOf({ available: true, needPathSetup: false })), false);
  assert.equal(isNotLoggedInYet(detectOf({ needPathSetup: true })), false);
  assert.equal(isNotLoggedInYet(null), false);
});

test('可用时不显示指引', () => {
  assert.equal(needsPathSetup(detectOf({ available: true, needPathSetup: true })), false);
  assert.equal(needsPathSetup(detectOf({ available: true, wxVersion: '4.2.0.53' })), false);
  assert.equal(needsPathSetup(detectOf()), false);
  assert.equal(needsPathSetup(null), false);
});

test('路径指引五步齐全，且每步都有标题与说明', () => {
  const steps = labels.PATH_SETUP.steps;
  assert.equal(steps.length, 5, '必须是五步');
  steps.forEach((s, i) => {
    assert.ok(s.title.length > 0, `第 ${i + 1} 步缺标题`);
    assert.ok(s.detail.length > 0, `第 ${i + 1} 步缺说明`);
  });
  // 五步必须依次覆盖用户给的截图路径：打开微信 → 三横线 → 设置 → 账号与存储 → 存储位置
  assert.match(steps[0].title, /打开.*微信/);
  assert.match(steps[1].title, /三横线/);
  assert.match(steps[2].title, /设置/);
  assert.match(steps[3].title, /账号与存储/);
  assert.match(steps[4].title, /存储位置/);
  // 五张示意图一一对应
  assert.deepEqual(
    steps.map((s) => s.figure),
    ['app', 'menu', 'settings', 'storage', 'path'],
  );
});

test('路径指引的每个失败态都有具体的下一步（不停在「连接失败」）', () => {
  const fails = [
    labels.PATH_SETUP.failEmpty,
    labels.PATH_SETUP.failShape,
    labels.PATH_SETUP.failNotFound,
    labels.PATH_SETUP.failNoFolder,
    labels.PATH_SETUP.failUnknown,
    labels.PATH_SETUP.notLoggedIn,
  ];
  fails.forEach((f, i) => {
    assert.ok(f.userMessage.length > 0, `失败态 ${i} 缺日常用语`);
    assert.ok(f.nextAction.length > 0, `失败态 ${i} 缺唯一下一步`);
  });
  // 六个失败态的文案互不相同，成员能分清是哪一种
  assert.equal(new Set(fails.map((f) => f.userMessage)).size, fails.length);
  assert.equal(new Set(fails.map((f) => f.nextAction)).size, fails.length);
  // 任何失败态都不允许只说「连接失败」
  fails.forEach((f) => {
    assert.ok(!f.userMessage.includes('连接失败'), '失败态不得停在「连接失败」');
  });
});

test('输入框占位符用中性示例，不含真实用户目录名', () => {
  assert.equal(labels.PATH_SETUP.placeholder, 'D:\\WeChat_files\\Documents');
  assert.match(labels.PATH_SAMPLE, /^D:\\WeChat_files\\Documents/);
  // 不得出现任何 wxid_ 形态的真实帐号目录
  assert.ok(!/wxid_/i.test(labels.PATH_SETUP.placeholder + labels.PATH_SAMPLE));
});

test('新增用户可见文案零技术术语', () => {
  const texts: string[] = [];
  const push = (v: unknown): void => {
    if (typeof v === 'string') texts.push(v);
    else if (Array.isArray(v)) v.forEach(push);
    else if (v && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(push);
  };
  push(labels.PATH_SETUP);
  push(labels.ONBOARD_ENTRY);
  push(labels.PATH_SAMPLE);

  const hits: string[] = [];
  texts.forEach((t) => {
    FORBIDDEN.forEach((w) => {
      if (t.includes(w)) hits.push(`「${w}」→ ${t}`);
    });
  });
  assert.deepEqual(hits, [], `发现禁用术语：\n${hits.join('\n')}`);
});

test('设置深链保留未完成的引导入口，完成后不再出现', () => {
  assert.deepEqual(settingsEntry('loading', {}, 'privacy'), {mode:'settings', resume:true});
  assert.equal(settingsEntry('loading', {}).mode, 'onboard');
  assert.equal(settingsEntry('onboard', {}, 'privacy').mode, 'onboard');
  assert.deepEqual(settingsEntry('loading', {onboardDone:true}, 'wechat'), {mode:'settings', resume:false});
  assert.deepEqual(settingsEntry('loading', {localList:true}), {mode:'settings', resume:true});
});
