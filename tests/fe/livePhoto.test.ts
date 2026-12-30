import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaSlides, type ArchiveMedia } from '../../src/library/archiveModel.ts';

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
