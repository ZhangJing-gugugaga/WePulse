import assert from 'node:assert/strict';
import test from 'node:test';
import { hostMessage, connectionStatus, localPath, storageFailure, storagePathError } from '../../src/settings/onboarding/needsPathSetup.ts';
import { backfillGroupIds, splitAliases } from '../../src/settings/onboarding/groupRules.ts';
import type { ErrCode, GroupView, WxDetect } from '../../src/ipc/contract.ts';

test('内置服务启动、重试和单群授权分开显示', () => {
  assert.equal(hostMessage(null), '');
  assert.match(hostMessage('unknown'), /无法确认/);
  assert.match(hostMessage('starting'), /正在启动/);
  assert.match(hostMessage('timeout'), /重试启动连接服务/);
  assert.match(hostMessage('exited'), /重新打开/);
  assert.match(hostMessage('failed'), /错误提示/);
  assert.match(hostMessage('ready'), /核对账号.*核对单群授权/);
  assert.doesNotMatch(hostMessage('ready'), /已连接微信|已授权|已同步/);
});

function unavailable(code: ErrCode, extra: Partial<WxDetect> = {}): WxDetect {
  return {
    available: false, hasLocalRecord: false, needPathSetup: false,
    reason: { code, userMessage: '连接失败', nextAction: '', retryable: false, detail: 'do-not-display' },
    ...extra,
  };
}

test('首次设置和重连识别目录、账号与可读状态，不能从目录推断可读', () => {
  const missing = unavailable('WX_KEY_UNAVAILABLE', { needPathSetup: true });
  assert.equal(connectionStatus(missing).action, 'guide');
  const location = { storageRoot: 'D:\\Documents\\xwechat_files', wxVersion: '4.2' };
  assert.equal(connectionStatus(unavailable('WX_NOT_LOGGED_IN', location)).action, 'retry');
  const blocked = connectionStatus(unavailable('WX_KEY_UNAVAILABLE', location));
  assert.match(blocked.title, /已找到.*无法读取/);
  assert.equal(blocked.action, 'diagnose');
  assert.ok(!JSON.stringify(blocked).includes(location.storageRoot!));
  assert.notEqual(connectionStatus({ ...missing, available: true }).action, 'continue');
  assert.equal(connectionStatus({ ...missing, available: true, accountVerified: true }).action, 'continue');
});

test('每种连接错误提供可执行的恢复指引，不展示诊断详情', () => {
  const codes: ErrCode[] = ['WX_NOT_LOGGED_IN', 'WX_VERSION_UNSUPPORTED', 'WX_SCHEMA_UNSUPPORTED',
    'WX_KEY_UNAVAILABLE', 'WX_DB_LOCKED', 'WX_SNAPSHOT_FAILED', 'WX_BLOCKED_BY_SECURITY', 'UNKNOWN'];
  for (const code of codes) {
    const hint = connectionStatus(unavailable(code));
    assert.match(hint.detail, code === 'WX_KEY_UNAVAILABLE' ? /导入或粘贴群消息/ : /重新检测|复制诊断信息/);
    assert.doesNotMatch(JSON.stringify(hint), /连接失败|do-not-display|关闭安全/);
  }
});

test('文件管理器复制的带引号地址可用，截断地址和远程地址不能作为本机路径', () => {
  const complete = 'D:\\文件夹 A\\Documents\\xwechat_files';
  assert.equal(localPath('  "' + complete + '" '), complete);
  assert.equal(storagePathError('"' + complete + '"'), null);
  for (const bad of ['', 'D:\\Documents\\xwechat_…', 'D:\\Doc...', 'D:folder', 'file:///C:/', '\\\\remote\\share', 'D:\\a\nb']) {
    assert.ok(storagePathError(bad), bad);
  }
  assert.match(storageFailure('NOT_FOUND'), /找不到/);
  assert.match(storageFailure('INVALID_ARG'), /上一级/);
});

test('回溯只提交仍然启用且用户选择的群，取消全部不会回退到全选', () => {
  const groups = Array.from({length: 6}, (_, i): GroupView => ({
    id: String(i), name: '群' + i, selected: i !== 2, paused: i === 3,
    policy: i === 4 ? 'paused' : i === 5 ? 'intelOnly' : 'all', myAliases: [],
  }));
  assert.deepEqual(backfillGroupIds(groups, null), ['0', '1']);
  assert.deepEqual(backfillGroupIds(groups, ['0', '2', '3', '4', '5', 'deleted']), ['0']);
  assert.deepEqual(backfillGroupIds(groups, []), []);
});

test('逐群昵称去重并兼容中文标点和英文分隔符', () => {
  assert.deepEqual(splitAliases(' 阿远、小远，阿远, 小王 '), ['阿远', '小远', '小王']);
});
