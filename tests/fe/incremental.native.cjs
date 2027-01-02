// 仅由 library.native.cjs 对本次临时库、临时导出目录运行。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

module.exports=async function verifyIncremental({p,click,python,chatFolder}){
  const edit=()=>click(p.locator('.ex-nav'),'聊天记录');
  const completed=p.locator('.ex-entry').filter({hasText:'聊天记录 · JSON · '});
  let round=0;
  const run=async result=>{
    await click(p,'开始导出');
    await completed.nth(round++).waitFor({timeout:45000});
    assert((await completed.first().innerText()).includes('JSON · '+result));
  };
  await edit();
  await p.getByLabel('文件格式').selectOption('json');
  await p.getByLabel('同名文件').selectOption('incremental');
  await p.getByLabel('附上关联待办标题').check();
  await run('已完成');
  const files=fs.readdirSync(chatFolder).filter(name=>name.endsWith('.json'));
  assert.equal(files.length,1);
  const file=path.join(chatFolder,files[0]);
  const read=()=>JSON.parse(fs.readFileSync(file,'utf8')).messages;
  const linked=()=>read().find(m=>m.content==='确认第二轮校对时间').todos;
  assert.equal(read().length,12001);
  assert.equal(linked(),'确认第二轮校对时间');
  const first=fs.statSync(file,{bigint:true}).mtimeNs;
  await edit();await run('无更新');
  assert.match(await completed.first().innerText(),/1 个会话均无变化，已保留上次导出的文件/);
  assert.equal(fs.statSync(file,{bigint:true}).mtimeNs,first);
  // 模拟同秒改名，不改 updated_at。
  const change=sql=>python(`import sqlite3,sys
db=sqlite3.connect(sys.argv[1])
assert db.execute("""${sql}""").rowcount==1
db.commit()`);
  change("UPDATE todo SET title='核对新版校样' WHERE account_id='sample-a' AND group_id='trial@chatroom' AND title='确认第二轮校对时间'");
  await edit();await run('已完成');
  assert.equal(linked(),'核对新版校样');
  change("UPDATE msg SET text='',withdraw_at=sent_at_utc WHERE account_id='sample-a' AND dedupe_key='candidate-3301'");
  await edit();await run('已完成');
  const current=read();
  assert.equal(current.length,12000);
  assert(!current.some(m=>m.id==='candidate-3301'));
  fs.appendFileSync(file,'\n手动批注');
  const edited=fs.readFileSync(file);
  await edit();await run('未完成');
  assert.match(await completed.first().innerText(),/上次导出的文件已被修改/);
  assert.deepEqual(fs.readFileSync(file),edited);
  assert(!fs.readdirSync(chatFolder).some(name=>name.endsWith('.part')));
  console.log('PASS native incremental JSON: 12001 rows, unchanged mtime, same-second title edit, withdrawal, edited file preserved');
};
