import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishLabel } from '../../src/settings/onboarding/finish.ts';
import { canTestService, serviceChanges } from '../../src/settings/sections/serviceSettings.ts';
import { formatOverdueCompact } from '../../src/lib/format.ts';
import { BUCKET_LABEL, STATUS_LABEL } from '../../src/lib/labels.ts';

test('部分失败仍能进入清单，正在读取或等待回执期间不能退出', () => {
  assert.equal(finishLabel(false,true,false,''), '先看已读出的待办');
  assert.equal(finishLabel(true,false,false,''), '打开待办清单');
  assert.equal(finishLabel(false,true,true,''), null);
  assert.equal(finishLabel(true,false,false,'active'), null);
  assert.equal(finishLabel(false,false,false,''), null);
});

test('服务配置未保存时不能测试，更换地址与撤销授权同时保存', () => {
  const saved = { baseUrl: 'https://example.org', model: 'a' };
  const change = serviceChanges(saved, 'https://other.example.org', 'a');
  assert.equal(canTestService(change.dirty,false,'example'),false);
  assert.deepEqual(change.patch.privacy, { modelNoticeAccepted: false });
  const rename = serviceChanges(saved,saved.baseUrl,'b');
  assert.equal(rename.patch.privacy, undefined);
  assert.equal(canTestService(rename.dirty,false,'example'),false);
  assert.equal(canTestService(false,false,'example'),true);
  assert.equal(canTestService(false,true,'example'),false);
  assert.equal(canTestService(false,false,'  '),false);
});

test('逾期时间与回看标签统一使用中文', () => {
  assert.deepEqual([0,59,60,1440].map(formatOverdueCompact),['','逾期 59 分钟','逾期 1 小时','逾期 1 天']);
  assert.equal(BUCKET_LABEL.archived,'回看');
  assert.equal(STATUS_LABEL.archived,'回看');
});
