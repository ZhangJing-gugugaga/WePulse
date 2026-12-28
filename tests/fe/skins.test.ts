import {test} from 'node:test';
import assert from 'node:assert/strict';
import { skinPalette, contrastRatio, defaults, editLook, getLook, initial, linkWindows, luminance, names, readPrefs, readable, skins, windows } from '../../src/skins/model.ts';

test('六套材质切换保持独立的参数和共享字号',()=>{
  let p={...initial,size:2};
  for(const [i,skin] of names.entries()) p=editLook({...p,skin},'panel',{density:10+i,motion:2});
  const saved=readPrefs(JSON.stringify(p));
  for(const [i,skin] of names.entries()){
    const item=getLook({...saved,skin},'note');
    assert.equal(item.density,10+i);
    assert.equal(item.motion,2);
    assert.equal(skins[skin].base+saved.size,[18,20,18,18,20,19][i]);
  }
  assert.equal(names.length,6);
});

test('解除联动复制四窗快照，重新联动以清单为准',()=>{
  const linked=editLook({...initial,skin:'ink'},'panel',{sun:42});
  const separate=editLook(linkWindows(linked,false),'panel',{sun:11});
  const changed=readPrefs(JSON.stringify(editLook(separate,'island',{sun:78})));
  assert.equal(getLook(changed,'island').sun,78);
  assert.equal(getLook(changed,'settings').sun,42);
  assert.equal(getLook(changed,'note').sun,42);
  const result=linkWindows(changed,true);
  for(const target of Object.keys(windows) as (keyof typeof windows)[]) assert.equal(getLook(result,target).sun,11);
});

test('偏好损坏不阻止清单打开，且不会引入外部图片',()=>{
  assert.equal(readPrefs('{').skin,'glass');
  assert.equal(readPrefs('{"skin":"__proto__"}').skin,'glass');
  const bad=editLook(initial,'panel',{tone:4,style:-1,motion:6,colors:[{base:'url(image)',accent:'#abc'}]});
  assert.deepEqual(getLook(readPrefs(JSON.stringify(bad)),'panel'),defaults('glass'));
});

test('主窗口只隐藏可选入口，兼容没有侧栏偏好的旧皮肤配置',()=>{
  const p=readPrefs(JSON.stringify({skin:'ink',hiddenPages:['tasks','contacts','contacts','chats','settings','unknown'],quoteAbove:true}));
  assert.deepEqual(p.hiddenPages,['contacts']);
  assert.equal(p.quoteAbove,true);
  assert.deepEqual(readPrefs('{"skin":"paper"}').hiddenPages,[]);
  assert.equal(readPrefs('{"skin":"glass","quoteAbove":"yes"}').quoteAbove,false);
});

test('12 套底色上的主要文字、强调色以及自定义低对比色均至少 4.5 比 1',()=>{
  for(const skin of names) for(const [base,accent] of skins[skin].colors){
    for(const original of [accent,base,'#162932','#faf9f3','#334150','#556372','#dce2e4','#aeb9be','#ff3366','#22aa88']){
      const a=luminance(base),b=luminance(readable(base,original));
      assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5);
    }
    const secondary=readable(base,luminance(base)>.179?'#334150':'#dce2e4',5.5);
    assert.ok(contrastRatio(base,secondary)>=5.5);
  }
});

test('主窗口明暗模式与全部皮肤联动，保留原色组和自定义材质',()=>{
  assert.equal(readPrefs('{"skin":"paper","colorMode":"constructor"}').colorMode,'skin');
  assert.equal(readPrefs('{"skin":"glass"}').colorMode,'skin');
  for(const skin of names){
    const look=defaults(skin);
    assert.equal(skinPalette(skin,look,'skin',false),look.colors[0]);
    for(const dark of [true,false]){
      const p=readPrefs(JSON.stringify({...initial,skin,colorMode:'system'}));
      const palette=skinPalette(skin,look,p.colorMode,dark);
      assert.deepEqual(palette,skinPalette(skin,look,dark?'dark':'light',!dark));
      assert.equal(luminance(palette.base)<.179,dark);
      assert(contrastRatio(palette.base,readable(palette.base,palette.accent))>=4.5);
      assert.deepEqual(getLook(p,'panel'),look);
    }
  }
});
