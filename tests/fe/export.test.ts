import test from 'node:test';
import assert from 'node:assert/strict';
import { initialOptions, effectiveOptions, eligibleGroups, exportMock, formats, includedAttachments } from '../../src/library/exportApi.ts';
import type { ExportStatus } from '../../src/library/exportApi.ts';
import type { GroupView } from '../../src/ipc/contract.ts';

const enabled: GroupView={id:'group',name:'合成群聊',selected:true,paused:false,policy:'all',myAliases:[]};

test('只向原生导出传递已选中且当前授权的会话，保护类型和保存方式',()=>{
  const groups:GroupView[]=[enabled,{...enabled,id:'x',selected:false},{...enabled,id:'y',paused:true},
    {...enabled,id:'z',policy:'paused'},{...enabled,id:'private',policy:'intelOnly'}];
  assert.deepEqual(eligibleGroups(groups),[enabled]);
  const raw={...initialOptions(),groups:groups.map(g=>g.id),linkedTodos:true};
  assert.deepEqual(effectiveOptions(raw,groups).groups,['group']);
  assert.deepEqual(effectiveOptions(initialOptions('private'),groups).groups,[]);
  assert.equal(effectiveOptions({...raw,layout:'job',mode:'overwrite'},groups).mode,'copy');
  assert.equal(effectiveOptions({...raw,names:'anonymous'},groups).linkedTodos,false);
  for(const format of ['chatlab-json','chatlab-jsonl','arkme-json','weclone'] as const){
    assert.equal(effectiveOptions({...raw,format},groups).linkedTodos,false);
  }
  assert.equal(Object.keys(formats).length,10);
});

test('HTML 和 ChatLab 明确勾选且不使用代称时可带出头像，和打包媒体独立',()=>{
  for(const format of Object.keys(formats) as Array<keyof typeof formats>){
    const base={...initialOptions('group'),format};
    assert.equal(effectiveOptions(base,[enabled]).includeAvatars,false);
    const requested={...base,includeAvatars:true};
    assert.equal(effectiveOptions(requested,[enabled]).includeAvatars,format==='html'||format.startsWith('chatlab-'));
    assert.equal(effectiveOptions(requested,[enabled]).includeMedia,false);
    assert.equal(effectiveOptions({...requested,names:'anonymous'},[enabled]).includeAvatars,false);
  }
});

test('导出媒体须显式勾选，代称和纯表格格式始终不打包',()=>{
  const base=initialOptions('group');
  assert.equal(effectiveOptions(base,[enabled]).includeMedia,false);
  const packed={...base,includeMedia:true};
  assert.equal(effectiveOptions({...packed,names:'anonymous'},[enabled]).includeMedia,false);
  for(const format of Object.keys(formats) as (keyof typeof formats)[]){
    assert.equal(effectiveOptions({...packed,format},[enabled]).includeMedia,!['sql','weclone','xlsx'].includes(format));
  }
});

test('旧计划不增加文件权限，附件选择和语音转写独立于消息范围',()=>{
  const legacy={...initialOptions('group'),includeMedia:true};
  assert.equal(includedAttachments(legacy),'图片、语音及转写、视频、表情');
  const selected=effectiveOptions({...legacy,mediaTypes:[2,4],includeTranscripts:false},[enabled]);
  assert.equal(includedAttachments(selected),'语音、PDF 和 TXT');
  assert.equal(includedAttachments({...selected,mediaTypes:[6]}),'办公文档');
  assert.deepEqual(selected.types,[]);
  assert.equal(includedAttachments({...selected,names:'anonymous'}),'');
  assert.equal(includedAttachments({...selected,includeMedia:false}),'');
});

test('演示导出支持创建计划、执行、取消和删除，未操作系统目录',()=>{
  const options=initialOptions('group');
  const run=(request:Parameters<typeof exportMock>[0])=>exportMock(request) as ExportStatus;
  assert.ok(run({action:'pickFolder'}).folder?.includes('演示'));
  const plan=run({action:'schedule',options,hours:24,first:1800000000}).schedules[0]!;
  const task=run({action:'run',id:plan.id}).running!;
  assert.equal(task.scheduled,true);
  assert.equal(run({action:'cancel',id:task.id}).history[0]?.canceled,true);
  assert.equal(run({action:'delete',id:plan.id}).schedules.length,0);
});
