import { useEffect, useState } from 'react';
import { Fingerprint, LockKeyhole, ShieldCheck } from 'lucide-react';
import { WindowBar } from '../components/WindowBar';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import type { HelloStatus, LockRequest, LockState } from '../ipc/contract';
import { readableError } from './libraryModel';
import './library.css';

function useLock(){
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const run=async(request:LockRequest,done:(s:LockState)=>void)=>{
    if(busy)return;
    setError('');setBusy(true);
    try{done(await invokeCmd('app_lock',request,120_000));}
    catch(e){setError(readableError(e));}
    finally{setBusy(false);}
  };
  return {run,busy,error};
}

export function Unlock({hello,onChange}:{hello:boolean;onChange:(s:LockState)=>void}){
  const [password,setPassword]=useState('');
  const {run,busy,error}=useLock();
  return <div className="library-root"><WindowBar title="已锁定"/><form className="lb-lock lb-unlock" onSubmit={e=>{e.preventDefault();void run({action:'password',password},onChange);setPassword('');}}>
    <LockKeyhole size={32}/>
    <h1>WePulse 已锁定</h1>
    <label>应用密码<input type="password" autoFocus autoComplete="off" placeholder="输入密码解锁" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>
    {error&&<p role="alert">{error}</p>}
    <button className="lib-btn primary" disabled={busy||!password}>解锁</button>
    {hello&&<button className="lib-btn" type="button" disabled={busy} onClick={()=>void run({action:'hello'},onChange)}><Fingerprint/>使用 Windows Hello</button>}
  </form></div>;
}

const helloHints: Record<HelloStatus,string> = {
  available:'启用时需通过系统验证。之后也可以用应用密码解锁。',
  setup:'请先打开 Windows 设置 → 账户 → 登录选项，配置 Windows Hello。',
  policy:'系统策略已停用 Windows Hello，仍可使用应用密码。',
  absent:'未检测到 Windows Hello 设备，可用应用密码。',
  busy:'验证设备正在使用中，请稍后重新检测。',
  unknown:'暂时无法确认 Windows Hello 状态，仍可使用应用密码。',
};

export function Security({notify}:{notify:(s:string)=>void}){
  const [status,setStatus]=useState<LockState>();
  const [password,setPassword]=useState('');
  const [next,setNext]=useState('');
  const [confirm,setConfirm]=useState('');
  const [hello,setHello]=useState(false);
  const [availability,setAvailability]=useState<HelloStatus>();
  const checkHello=async()=>{
    setAvailability(undefined);
    try {
      const result=await invokeCmd('app_lock',{action:'helloStatus'});
      setAvailability(result.helloStatus ?? 'unknown');
    } catch { setAvailability('unknown'); }
  };
  const {run,busy,error}=useLock();
  useEffect(()=>{if(!USE_MOCK)void checkHello();},[]);
  useEffect(()=>{void invokeCmd('app_lock',{action:'status'}).then(s=>{setStatus(s);setHello(s.hello);}).catch(e=>notify(readableError(e)));},[notify]);
  const done=(s:LockState)=>{
    setStatus(s);setPassword('');setNext('');setConfirm('');setHello(s.hello);
    notify(!s.enabled?'应用锁已关闭':!status?.enabled?'应用锁已启用':s.hello!==status.hello
      ? s.hello?'已允许 Windows Hello 解锁':'已关闭 Windows Hello 解锁':'应用密码已更新');
  };
  const onlyHello=!!status?.enabled&&hello!==status.hello&&!next&&!confirm;
  const valid=status&&(!status.enabled||password)&&(!hello||availability==='available')&&
    (onlyHello||(next.trim()&&Array.from(next).length>=8&&next===confirm));
  return <section className="lib-page">
    <form className="lb-lock" onSubmit={e=>{
      e.preventDefault();
      if(valid)void run(onlyHello?{action:'setHello',password,hello}:{action:'set',password,newPassword:next,hello},done);
    }}>
      <ShieldCheck size={32}/>
      <h1>应用锁</h1>
      <p>启用后，每次启动需先解锁。使用 Ctrl + Shift + L 可立即锁定全部窗口，暂停定时读取和导出。</p>
      {status?.enabled&&<>
        <button type="button" className="lib-btn primary" disabled={busy} onClick={()=>void run({action:'lock'},setStatus)}><LockKeyhole/>立即锁定</button>
        <label>当前应用密码<input type="password" autoComplete="off" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></label>
      </>}
      <label>{status?.enabled?'新密码':'设置应用密码'}<input type="password" placeholder="至少 8 个字符" autoComplete="new-password" maxLength={128} value={next} onChange={e=>setNext(e.target.value)}/></label>
      <label>再次输入密码<input type="password" autoComplete="new-password" maxLength={128} value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>
      {confirm&&next!==confirm&&<p role="alert">两次密码不一致</p>}
      {!USE_MOCK&&<>
        <label className="lb-hello"><input type="checkbox" checked={hello} aria-describedby="hello-state"
          disabled={!status||busy||(!hello&&availability!=='available')} onChange={e=>setHello(e.target.checked)}/>同时允许 Windows Hello 解锁</label>
        <p id="hello-state" role="status">
          {availability?helloHints[availability]:'正在检查 Windows Hello…'}
          {availability&&availability!=='available'&&<button className="lb-link" type="button" disabled={busy} onClick={checkHello}>重新检测</button>}
          {onlyHello&&' 只需输入当前应用密码，无需设置新密码。'}
          {hello&&availability&&availability!=='available'&&' 如需立即修改密码，请先取消勾选 Windows Hello。'}
        </p>
      </>}
      <p>{USE_MOCK?'演示模式仅在此页生效，请使用虚构密码。':'请妥善保存密码，应用无法找回。应用锁保护窗口访问，磁盘上的数据库和已导出的文件需单独保护。'}</p>
      {error&&<p role="alert">{error}</p>}
      <div><button disabled={busy||!valid} className="lib-btn primary">{onlyHello?'保存解锁方式':status?.enabled?'更新应用锁':'启用应用锁'}</button>
        {status?.enabled&&<button type="button" className="lb-link" disabled={busy||!password} onClick={()=>void run({action:'disable',password},done)}>关闭应用锁</button>}</div>
    </form>
  </section>;
}
