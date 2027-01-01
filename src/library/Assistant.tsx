import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpenText, Check, ChevronRight, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import type { GroupView } from '../ipc/contract';
import { invokeCmd, USE_MOCK } from '../ipc/client';
import { localStamp, readableError } from './libraryModel';
import { AssistantControls, dates, scopeNames, type AssistantMenu } from './assistantControls';
import type { AssistantRequest, AssistantScope, AssistantState, AssistantTurn } from './assistantTypes';
import './assistant.css';

type Props = { groups: GroupView[]; initialGroup?: string; summaryScope?: AssistantScope; onMessage: (id: number) => void };
type Confirm = { kind: 'forget'; all: boolean } | { kind: 'send'; mode: AssistantRequest['mode']; question: string };
const summary = '按主题总结这段聊天的进展、已确认的决定和待跟进事项，标明时间与负责人。';
const examples = ['有哪些事情需要我回复？', '最近一次改期是怎么定的？', '谁承诺了什么，什么时候交？'];
const blockedText = {
  privacy: '请先确认微信只读与 AI 整理授权。',
  key: '请先在设置中配置模型并测试密钥。',
  quota: '本机今日或本月的调用次数已达上限。',
};

export function Assistant({ groups, initialGroup, summaryScope, onMessage }: Props) {
  const allowed = groups.filter(g => g.selected && !g.paused && !['paused','intelOnly'].includes(g.policy));
  const [error, setError] = useState('');
  if (!allowed.length) return <section className="lb-empty">
    <Sparkles size={30}/><h2>先勾选要询问的会话</h2>
    <p>助手只查询已勾选且未暂停的群聊和私聊。</p>
    <button className="lib-btn primary" onClick={() => void invokeCmd('settings_open', { section:'wechat' }).catch(e => setError(readableError(e)))}>微信与群聊</button>
    {error && <p role="alert">{error}</p>}
  </section>;
  return <Conversation key={JSON.stringify([initialGroup, allowed.map(g => g.id).sort()])}
    groups={allowed} initialGroup={initialGroup} summaryScope={summaryScope} onMessage={onMessage}/>;
}

function Conversation({ groups, initialGroup, summaryScope, onMessage }: Props) {
  const [scope, setScope] = useState<AssistantScope>(() => {
    const group = initialGroup ? groups.find(g => g.id === initialGroup) : groups[0];
    return { ...dates('7'), keyword:'', ...summaryScope, groupIds:group?[group.id]:[] };
  });
  const previewSummary=useRef(!!summaryScope);
  const [page, setPage] = useState<AssistantState>();
  const [question, setQuestion] = useState('');
  const [remember, setRemember] = useState(false);
  const [askFirst, setAskFirst] = useState(true);
  const [confirm, setConfirm] = useState<Confirm>();
  const [menu, setMenu] = useState<AssistantMenu>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [temporary, setTemporary] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const serial = useRef(0);
  const focus = useCallback(() => field.current?.focus(), []);
  const invalid = !scope.groupIds.length ? '选择要询问的群聊或私聊' :
    !scope.from || !scope.to || scope.from > scope.to ? '请检查起止日期' : '';
  const ready = page && !page.blocked && page.total > 0 && !busy && !invalid;
  const change = (next: AssistantScope) => {
    if (busy) return;
    previewSummary.current=false;
    serial.current++;
    setPage(undefined);
    setConfirm(undefined);
    setError('');
    setTemporary(false);
    setScope({ ...next });
  };
  useEffect(() => {
    if (invalid) return;
    const ticket = ++serial.current;
    const timer = window.setTimeout(() => {
      void invokeCmd('assistant_open', { scope }).then(value => {
        if (serial.current !== ticket) return;
        setPage(value); setTemporary(false);
        if(previewSummary.current && !value.blocked && value.total>0){
          setConfirm({kind:'send',mode:'summary',question:summary});
        }
        previewSummary.current=false;
      }).catch(e => {
        if (serial.current === ticket) { setPage(undefined); setError(readableError(e)); }
      });
    }, scope.keyword ? 220 : 0);
    return () => { window.clearTimeout(timer); serial.current++; };
  }, [invalid, scope, refresh]);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [page, busy]);
  const settings = (section: string) => void invokeCmd('settings_open', { section }).catch(e => setError(readableError(e)));
  const run = async (task: Confirm) => {
    if (!page || busy) return;
    const id = ++serial.current;
    setConfirm(undefined);
    setError('');
    setBusy(task.kind === 'forget' ? '正在清除本机记忆' : '正在核对消息并生成回答');
    try {
      const request = { scope, ticket: page.ticket };
      const result = task.kind === 'forget'
        ? await invokeCmd('assistant_forget', { request: { ...request, all: task.all } })
        : await invokeCmd('assistant_ask', { request: { ...request, question: task.question, mode: task.mode, remember, consent: true } }, 230_000);
      if (id !== serial.current) return;
      setPage(result);
      setTemporary(task.kind === 'send' && !remember);
      if (task.kind === 'send') setQuestion('');
    } catch (e) {
      if (id !== serial.current) return;
      setError(readableError(e));
      if ((e as {code?:string})?.code === 'CANCELLED') {
        setPage(undefined);
        setQuestion('');
      } else setRefresh(v => v + 1);
    } finally {
      if (id === serial.current) setBusy('');
    }
  };
  const submit = (mode: AssistantRequest['mode']) => {
    const text = mode === 'summary' ? summary : question.trim();
    if (!ready || !text || confirm) return;
    const task: Confirm = { kind: 'send', question: text, mode };
    if (askFirst) setConfirm(task);
    else void run(task);
  };
  const refreshPage = () => { change(scope); setRefresh(v => v + 1); };
  return <section className="lib-page as-page">
    <header className="as-header">
      <h1 className="lib-heading">AI 助手</h1>
      <div className="as-usage">
        {page && <button onClick={() => settings('key')} title="打开 AI 与密钥设置">
          {page.model} · 本机今日 {page.todayCalls}{page.dayLimit && '/' + page.dayLimit} 次，本月 {page.monthCalls}{page.monthLimit && '/' + page.monthLimit} 次
          <ChevronRight size={13}/>
        </button>}
        <button onClick={refreshPage} title="刷新范围与用量" aria-label="刷新范围与用量" disabled={!!busy}><RefreshCw size={15}/></button>
      </div>
    </header>
    <AssistantControls groups={groups} scope={scope} change={change} menu={menu} toggle={setMenu}
      returnToQuestion={focus} recent={page?.recent ?? []} forget={all => setConfirm({ kind:'forget', all })}
      allowForget={!!page} disabled={!!busy || !!confirm}/>
    <div className="as-feed" ref={feed} role="log" aria-label="问答记录" aria-busy={!!busy}>
      {page?.turns.map((turn, i) => <Turn key={i + turn.at} turn={turn} onMessage={onMessage}
        temporary={temporary && i === page.turns.length - 1}/>)}
      {!page?.turns.length && !busy && <div className="as-start">
        <Sparkles size={28} aria-hidden/>
        <h2>{invalid || (page ? page.blocked ? '连接已配置的模型' : page.total ? '想从聊天里找什么？' : '没有找到可用的聊天文字' : error ? '暂时无法打开问答' : '正在核对范围…')}</h2>
        {page && !page.blocked && (page.total ? <>
          <p>{USE_MOCK ? '本机演示仅摘录示例消息，不会调用模型。' : '可以从一个问题开始，回答中的「原话」能带你回到消息现场。'}</p>
          <div className="as-examples">{examples.map(q =>
            <button key={q} onClick={() => { setQuestion(q); focus(); }}>{q}</button>)}</div>
        </> : <p>{scope.keyword.trim()?'只查微信原话，本机保存的附件转写不参与总结。试试更换关键词或日期。':'试试扩大日期范围，或在桌面清单里读取微信。'}</p>)}
        {!!invalid && <button className="lib-btn" onClick={() => invalid.startsWith('选择') ? setMenu('button') : change({ ...scope, ...dates('7') })}>
          {scope.groupIds.length ? '重置日期' : '选择会话'}
        </button>}
      </div>}
      {busy && <p className="as-progress" role="status"><RefreshCw className="lb-spinning" size={16}/> {busy}…</p>}
    </div>
    {page?.blocked && <div className="as-alert">{blockedText[page.blocked]}
      <button className="lib-btn" onClick={() => settings(page.blocked === 'privacy' ? 'privacy' : 'key')}>打开设置</button>
    </div>}
    {error && <div className="as-alert" role="alert"><span>{error}</span>
      <button className="lib-btn" disabled={!!busy} onClick={refreshPage}>刷新</button></div>}
    {confirm ? <div className="as-confirm" role="alertdialog" aria-label="确认操作" onKeyDown={e => { if (e.key === 'Escape') setConfirm(undefined); }}>
      {confirm.kind === 'forget' ? <>
        <strong>清除{confirm.all ? '本账号全部' : '当前范围'}问答记忆？</strong>
        <p>清除后无法恢复。微信原话和待办不受影响。</p>
      </> : <>
        <strong>{confirm.mode === 'summary' ? '总结所选聊天' : '发送本次问题'}</strong>
        <p>{scopeNames(scope, groups)} · {scope.from} 至 {scope.to}{scope.keyword && ' · 含「' + scope.keyword + '」'}</p>
        <p>{USE_MOCK ? '仅在浏览器内演示，未连接模型。' :
          '将问题、会话名、发言人、时间和最多 ' + Math.min(page?.total ?? 0, page?.maxMessages ?? 0) +
          ' 条聊天文字发送给 ' + page?.model + '。失败最多重试 ' + page?.retries + ' 次，每次计入用量。'}
          {remember ? '会同步发送当前范围的问答摘要，并把新问答保存在本机。' : '本次独立提问，不保存问答。'}</p>
      </>}
      <div className="as-actions">
        <button autoFocus className="lib-btn" onClick={() => setConfirm(undefined)}>取消</button>
        <button className="lib-btn primary" onClick={() => void run(confirm)}>
          {confirm.kind === 'forget' ? <><Trash2 size={15}/>确认清除</> : <><Check size={15}/>确认发送</>}
        </button>
      </div>
    </div> : <div className="as-composer">
      <textarea ref={field} rows={2} aria-label="向聊天记录提问" maxLength={1000} disabled={!!busy}
        placeholder="输入问题，键入 @ 选择会话。Ctrl + Enter 发送" value={question}
        onChange={e => {
          const text = e.target.value;
          const input = e.nativeEvent as InputEvent;
          if (!input.isComposing && input.inputType === 'insertText' && text.slice(0, -1) === question &&
            /(?:^|[\s\p{Script=Han}，。！？、：；])[@＠]$/u.test(text)) {
            setMenu('question');
          } else setQuestion(text);
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' && e.ctrlKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit('question'); }
        }}/>
      <div className="as-actions">
        <label title="只在同一账号、会话、日期和关键词范围内使用以往问答。关闭后单独提问，下一次操作后丢弃临时回答。">
          <input type="checkbox" checked={remember} disabled={!!busy} onChange={e => setRemember(e.target.checked)}/>记住问答
        </label>
        <label><input type="checkbox" checked={askFirst} disabled={!!busy} onChange={e => setAskFirst(e.target.checked)}/>发送前确认</label>
        <button className="lib-btn as-summary" onClick={() => submit('summary')} disabled={!ready}><BookOpenText size={16}/>总结聊天</button>
        <button className="lib-btn primary" onClick={() => submit('question')} disabled={!ready || !question.trim()}>
          <ArrowUp size={16}/>发送</button>
      </div>
      <small>{USE_MOCK ? '浏览器演示 · 不外发' : '仅发送所选直读文字给已配置的模型'}
        {page && !page.blocked && ' · 共 ' + page.total + ' 条，每次最多取 ' + page.maxMessages + ' 条'}
        {remember ? ' · 附带并保存本范围问答' : ' · 独立提问，不保存'}
      </small>
    </div>}
  </section>;
}

function Turn({ turn, onMessage, temporary }: { turn: AssistantTurn; onMessage: Props['onMessage']; temporary: boolean }) {
  const ids = [...new Set(turn.points.flatMap(point => point.ids))];
  return <article className="as-turn">
    <p className="as-question">{turn.question}</p>
    <div className="as-meta"><Sparkles size={15}/>{turn.model} · {localStamp(turn.at)}</div>
    {!turn.points.length && <p>这批聊天里没有找到足够的依据。可以指定原话关键词或换个时间范围再问。</p>}
    {turn.points.map((point, i) => <p key={i}>{point.text}{point.ids.map(id =>
      <button key={id} className="as-source" onClick={() => onMessage(id)} title="查看原话和关联待办">
        原话 {ids.indexOf(id) + 1}
      </button>)}</p>)}
    <small>依据 {turn.used} / {turn.total} 条文字{turn.compressed && ' · 已抽样或压缩'}
      {turn.tokens > 0 && ' · 估算 ' + turn.tokens + ' token'}{turn.attempts > 1 && ' · 含重试共 ' + turn.attempts + ' 次'}
      {temporary ? ' · 临时回答' : ' · 已记住'}</small>
  </article>;
}
