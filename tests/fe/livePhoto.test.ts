import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaSlides, wallItems, type ArchiveMedia } from '../../src/library/archiveModel.ts';
import type {LibraryMessage} from '../../src/ipc/contract.ts';

test('媒体墙按本地日期分组，跨会话切换保持消息与附件配对，跳过撤回和缺件',()=>{
  const photo={handle:'still',mime:'image/png',size:8,live:true};
  const video={handle:'clip',mime:'video/mp4',size:8};
  const row=(id:number,files:ArchiveMedia[]):LibraryMessage=>({
    id,groupId:'chat'+id,typeCode:3,text:'',textDecoded:true,isSystem:false,withdrawn:false,
    mine:false,hasTodo:false,starred:false,sentAtLocal:id<4?'2026-12-02T00:10:00':'2026-12-01T23:30:00',
    attachment:{entryId:String(id),files}
  });
  const {days,slides}=wallItems([row(1,[photo]),row(2,[video]),{...row(3,[photo]),withdrawn:true},
    row(4,[]),row(5,[photo,video,{...photo,handle:'extra',live:false}])]);
  assert.deepEqual(Array.from(days.values(),d=>[d.indices,d.missing.map(m=>m.id)]),[[[0,1],[3]],[[2,3],[4]]]);
  assert.deepEqual(slides.map(s=>[s.key,s.message.id,!!s.clip]),[
    ['1:still',1,false],['2:clip',2,false],['5:still',5,true],['5:extra',5,false]]);
});

test('只有档案明确标记且图片后紧跟视频时才合并为实况照片',()=>{
  const photo:ArchiveMedia={handle:'photo',mime:'image/png',size:1};
  const live={...photo,live:true};
  const video={handle:'video',mime:'video/mp4',size:8};
  const audio={handle:'audio',mime:'audio/wav',size:5};
  assert.deepEqual(mediaSlides([live,video,photo]),[{still:live,clip:video},{still:photo}]);
  assert.deepEqual(mediaSlides([photo,video]),[{still:photo},{still:video}]);
  assert.deepEqual(mediaSlides([live,audio,video]),[{still:live},{still:audio},{still:video}]);
  assert.deepEqual(mediaSlides([video,live]),[{still:video},{still:live}]);
  assert.deepEqual(mediaSlides([]),[]);
});
