import test from 'node:test';
import assert from 'node:assert/strict';
import type { GroupView, ReadStateView, WxDetect, ErrCode } from '../../src/ipc/contract.ts';
import { connectionStatus, detectionFacts } from '../../src/settings/onboarding/needsPathSetup.ts';
import { groupLabels, retryGroupIds, selectionChanges } from '../../src/settings/onboarding/groupRules.ts';
import { callLimit, usageWarning, validServiceAddress } from '../../src/settings/sections/serviceSettings.ts';

function detect(extra: Partial<WxDetect> = {}, code: ErrCode = 'WX_KEY_UNAVAILABLE'): WxDetect {
  return {available: false, accountVerified: false, hasLocalRecord: false, needPathSetup: false,
    accountMasked: 'private-candidate', storageRoot: 'private-path',
    reason: {code, userMessage: '', nextAction: '', detail: 'private-detail', retryable: false}, ...extra};
}

test('运行、目录和旧账号都不是当前登录证据，多账号不会默认选中', () => {
  const multi = detect({ installed: true, clientRunning: true, accountCount: 2 });
  assert.match(connectionStatus(multi).title, /多个账号/);
  assert.equal(connectionStatus(multi).action, 'diagnose');
  assert.match(detectionFacts(multi).join(' '), /2 个账号目录/);
  for (const result of [multi, detect({accountCount:1}), detect({available:true, accountVerified:false})]) {
    assert.notEqual(connectionStatus(result).action, 'continue');
    assert.doesNotMatch(JSON.stringify([connectionStatus(result), detectionFacts(result)]), /private-/);
  }
  assert.equal(connectionStatus(detect({available:true, accountVerified:true})).action, 'continue');
});

test('仅有电脑版微信时说明读取缺口并引导手动导入，不要求给管理员发诊断', () => {
  for (const accountCount of [1,2]) {
    const status = connectionStatus(detect({clientRunning:true, accountCount}));
    assert.match(status.detail, /导入或粘贴聊天记录/);
    assert.doesNotMatch(status.detail, /管理员/);
    assert.notEqual(status.action, 'continue');
  }
});

test('安装证据、启动、目录及同步错误分别指向对应动作', () => {
  assert.match(connectionStatus(detect({installed:false,clientRunning:false,needPathSetup:true})).title, /未检测/);
  assert.match(connectionStatus(detect({installed:true,clientRunning:false})).title, /尚未启动/);
  assert.equal(connectionStatus(detect({clientRunning:true,needPathSetup:true})).action, 'guide');
  const denied = detect({},'WX_SNAPSHOT_FAILED');
  denied.reason!.userMessage = '无法访问微信数据目录';
  assert.match(connectionStatus(denied).detail, /Windows/);
  assert.match(connectionStatus(detect({},'WX_NO_LOCAL_RECORD')).detail, /同步/);
  assert.match(connectionStatus(detect({accountVerified:true})).detail, /读取授权/);
});

const groups: GroupView[] = ['112233','994422','553311','772266'].map((id,index) => ({
  id: id+'@chatroom', name: '项目群', policy: 'all', selected:index !== 3, paused: index === 2, myAliases:[]
}));
const ids=groups.map(g=>g.id);

test('同名群显示短尾号，确认时只更新本人实际改过且仍存在的群', () => {
  const labels = groupLabels(groups);
  assert.equal(new Set(labels.values()).size, 4);
  assert.doesNotMatch([...labels.values()].join(' '), /@chatroom|112233/);
  assert.deepEqual(selectionChanges(groups, new Map([
    [ids[0]!,{groupId:ids[0]!, selected:true}],
    [ids[1]!,{groupId:ids[1]!, selected:false, myAliases:['不再提交']}],
    [ids[2]!,{groupId:ids[2]!, paused:false}],
    ['old',{groupId:'old', selected:true}],
  ])), [{groupId:ids[1], selected:false},{groupId:ids[2],paused:false}]);
});

test('回溯仅重试上一轮已确认失败且仍然启用的目标，不扩大到其他群', () => {
  const read: ReadStateView = {
    running:false, trigger:'backfill', runId:'run-1', doneGroups:4, totalGroups:4, pendingAnalysis:0,
    perGroup:ids.map((id,i)=>({groupId:id,groupName:'项目群',inserted:0,skipped:0,phase:i===0?'done':'failed'})),
  };
  assert.deepEqual(retryGroupIds(read, 'run-1', ids, groups), [ids[1]]);
  assert.deepEqual(retryGroupIds(read, 'run-2', ids, groups), []);
  assert.deepEqual(retryGroupIds({...read,running:true}, 'run-1', ids, groups), []);
  assert.deepEqual(retryGroupIds({...read,trigger:'scheduled'}, 'run-1', ids, groups), []);
  assert.deepEqual(retryGroupIds(read, 'run-1', [ids[0]!], groups), []);
  assert.deepEqual(retryGroupIds(null, 'run-1', ids, groups), []);
});

test('清空、负数、小数、溢出都不清除调用上限，80% 与到限提示分开', () => {
  for(const input of ['', ' ', '-1', '2.5', '1e5','9007199254740992']) assert.equal(callLimit(input),null);
  assert.equal(callLimit('0'),0);
  assert.equal(callLimit('15'),15);
  assert.equal(usageWarning(10,0),'');
  assert.equal(usageWarning(11,15),'');
  assert.match(usageWarning(12,15),/80%/);
  assert.match(usageWarning(15,15),/达到/);
});

test('不保存附带凭据、片段和查询参数的服务地址', () => {
  assert.ok(validServiceAddress('https://example.invalid/v1'));
  assert.ok(validServiceAddress('http://127.0.0.1:4411/v1'));
  for(const input of ['not a URL','ftp://example.invalid','https:example.invalid','https://u:s@example.invalid','https://example.invalid/?x=y','https://example.invalid/#hash','https://example.invalid/has spaces']){
    assert.equal(validServiceAddress(input),false);
  }
});
