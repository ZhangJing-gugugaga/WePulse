import test from 'node:test';
import assert from 'node:assert/strict';
import {filterRange,mergeMessages,messageTitle,voiceTitle} from '../../src/library/libraryModel.ts';
import type { LibraryMessage } from '../../src/ipc/contract.ts';
const m=(id:number,text='正文'):LibraryMessage=>({id,text,groupId:'chat',typeCode:1,textDecoded:true,sentAtLocal:'2026-01-01T00:00:00+08:00',isSystem:false,withdrawn:false,mine:false,starred:false,hasTodo:false});
test('语音转待办优先带入命中的一段，未搜索时沿用第一段，撤回后不带入',()=>{
  const voice={...m(7,'[语音]'),typeCode:34,attachment:{entryId:'item',files:[
    {mime:'audio/wav',handle:'a',size:1,transcript:'登记参会名单'},
    {mime:'audio/wav',handle:'b',size:1,transcript:'发出 PDF 议程'},
  ]}};
  assert.equal(voiceTitle(voice,' pdf '),'发出 PDF 议程');
  assert.equal(voiceTitle(voice,''),'登记参会名单');
  assert.equal(voiceTitle(voice,'语音'),'登记参会名单');
  assert.equal(voiceTitle({...voice,withdrawn:true},'议程'),undefined);
  assert.equal(voiceTitle({...voice,typeCode:3},'议程'),undefined);
});
test('跨页去重并保留未翻动一侧的加载状态和更正内容',()=>{
 const prev={items:[m(3),m(2)],older:true,newer:true};
 const next={items:[m(2,'更新'),m(1)],older:false,newer:true};
 assert.deepEqual(mergeMessages(prev,next,'before'),{items:[m(3),m(2,'更新'),m(1)],older:false,newer:true});
 const fresh={items:[m(4),m(3)],older:true,newer:false};
 assert.deepEqual(mergeMessages(prev,fresh,'after'),{items:[m(4),m(3),m(2)],older:true,newer:false});
});
test('聊天翻页采用新的置顶列表，清除或撤回后不沿用旧预览',()=>{
 const next={items:[m(1)],older:false,newer:true};
 const pinned={...next,pins:[{id:1,groupId:'chat',text:'原话',updatedAt:'2026-01-01T00:00:00+08:00'}]};
 assert.equal(mergeMessages(pinned,next,'before').pins,undefined);
 assert.deepEqual(mergeMessages(next,pinned,'after').pins,pinned.pins);
});
test('撤回标记优先于正文，日期包含所选当日最后一秒',()=>{
 assert.equal(messageTitle({...m(1),withdrawn:true}),'消息已撤回');
 assert.deepEqual(filterRange('2026-01-03','2026-01-03'),{from:'2026-01-03T00:00:00',to:'2026-01-03T23:59:59'});
});
