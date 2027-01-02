import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DateField } from './DateField';
import { AppWindow, ArrowDown, ArrowLeft, BookmarkPlus, CalendarDays, ChartNoAxesCombined, ChevronDown, ChevronRight, Copy, Download, FileText, History, Image, Link2, ListChecks, ListPlus, LocateFixed, MessageCircle, MessagesSquare, Pin, RefreshCw, Search, SlidersHorizontal, Sparkles, Star, UsersRound, X } from 'lucide-react';
import { invokeCmd } from '../ipc/client';
import type { GroupView, LibraryConversation, LibraryMessage, LibraryPage, LibraryQuery, RoomPin } from '../ipc/contract';
import { categories, filterRange, localStamp, mergeMessages, messageTitle, readableError, voiceTitle, type LibraryArea } from './libraryModel';
import { MessageActions } from './MessageActions';
import { Avatar } from './Avatar';
import { Match } from './Match';
import { ChatCalendar } from './ChatCalendar';
import { useAppearance } from '../skins/appearance';
import { currentPeriod } from './analyticsTools';
import type { AssistantScope } from './assistantTypes';

type Props={
  area: LibraryArea; group?:string; anchor?:number;
  initialKeyword?:string;history:()=>void;media:(id:string)=>void;
  groups:GroupView[]; catalog:LibraryConversation[];
  go:(area:LibraryArea,group?:string,anchor?:number)=>void; notify:(s:string)=>void;
  summarize:(scope:AssistantScope)=>void;
  revision:number; busy:boolean; refresh:()=>void; settings:()=>void;
};
const titles:Partial<Record<LibraryArea,string>>={search:'全局搜索',saved:'本机收藏',media:'图片与视频',records:'其他资料',contacts:'通讯录',chats:'聊天记录'};
const emptyPage:LibraryPage={items:[],older:false,newer:false};
const ConversationDetails=lazy(()=>import('./ConversationDetails'));
const MediaGrid=lazy(()=>import('./MediaGrid').then(m=>({default:m.MediaGrid})));
const MediaWall=lazy(()=>import('./MediaWall'));
const VoiceReview=lazy(()=>import('./VoiceReview'));

const cards={file:['文件',FileText],applet:['小程序',AppWindow],history:['聊天记录',MessagesSquare],link:['链接',Link2]} as const;
function ChatCard({card,query,copy}:{card:NonNullable<LibraryMessage['card']>;query:string;copy:(text:string)=>void}){
  const [name,Icon]=cards[card.kind];
  const title=<strong><Match text={card.title} query={query}/></strong>;
  const preview=card.lines?.length?card.lines:card.url?[card.url]:[];
  const match=query&&preview.some(line=>line.toLowerCase().includes(query.toLowerCase()));
  return <div className="lb-text lb-share">
    <small><Icon size={15}/>{name}{card.bytes!=null&&' · '+card.bytes.toLocaleString('zh-CN')+' 字节'}</small>
    {preview.length?<details open={!!match}>
      <summary>{title}<ChevronRight size={15}/></summary>
      {card.lines&&<small>本机已读取的转发内容，可能不完整</small>}
      {preview.map((line,i)=><p key={i}><Match text={line} query={query}/></p>)}
      {card.url&&<button className="lb-link" onClick={()=>copy(card.url!)}><Copy size={14}/>复制链接</button>}
    </details>:title}
  </div>;
}
function GroupPins({pins,locate,scroller}:{pins:RoomPin[];locate:(id:number)=>void;scroller:React.RefObject<HTMLDivElement|null>}) {
  const [open,expand]=useState(false);
  const toggle=useRef<HTMLButtonElement>(null);
  const atBottom=useRef(false);
  const change=(next:boolean)=>{
    const box=scroller.current;
    atBottom.current=!!box&&box.scrollHeight-box.clientHeight-box.scrollTop<2;
    expand(next);
  };
  useLayoutEffect(()=>{
    const box=scroller.current;
    if(atBottom.current&&box)box.scrollTop=box.scrollHeight;
  },[open,scroller]);
  const first=pins[0];
  if(!first)return null;
  return <section className="lb-pins" aria-label="群置顶消息" onKeyDown={e=>{
    if(e.key==='Escape'&&open){change(false);toggle.current?.focus();}
  }}>
    <button ref={toggle} aria-expanded={open} aria-label="置顶消息" onClick={()=>change(!open)}>
      <Pin size={15}/><b>置顶消息 · {pins.length}</b>
      <span>{open?'更新于 '+localStamp(first.updatedAt):first.text||'查看原消息'}</span>
      <ChevronDown size={16}/>
    </button>
    {open&&<div>{pins.map(pin=><button key={pin.id} onClick={()=>locate(pin.id)}>
      <small>{pin.sender||'未署名'}</small><span>{pin.text||'查看原消息'}</span><LocateFixed size={15}/>
    </button>)}</div>}
  </section>;
}

export function Chat({area,group,anchor,go,notify,catalog,groups,revision,busy,refresh,settings,initialKeyword,history,media,summarize}:Props) {
  const {quoteAbove}=useAppearance();
  const chat=area==='chats', gallery=area==='media';
  const [selected,pick]=useState(group??(chat&&!anchor?catalog[0]?.id:''));
  const [focus,setFocus]=useState(anchor);
  const [session,setSession]=useState('');
  const [keyword,search]=useState(initialKeyword||'');
  const saveSearch=async()=>{
    if(!keyword.trim())return;
    try{
      await invokeCmd('library_search_history',{request:{action:'save',keyword:keyword.trim(),groupId:selected||undefined}});
      notify('已保存关键词和会话范围，可在「搜索记录」再次查找');
    }catch(e){notify(readableError(e));}
  };
  const [filter,setFilter]=useState(false);
  const [dates,setDates]=useState(false);
  const [start,setStart]=useState('');
  const [end,setEnd]=useState('');
  const [sender,setSender]=useState<{id:string;name:string}>();
  const defaultType=gallery?'media':area==='records'?'payment':'all';
  const [category,setCategory]=useState(defaultType);
  const [page,setPage]=useState(emptyPage);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [action,setAction]=useState<{id:number;transcript?:string}>();
  const openActions=(m:LibraryMessage)=>setAction({id:m.id,transcript:voiceTitle(m,keyword)});
  const [voice,review]=useState<{id:number;handle:string;changed?:boolean}>();
  const speaking=voice&&page.items.find(m=>m.id===voice.id&&!m.withdrawn);
  const audio=speaking?.attachment?.files.find(f=>f.handle===voice?.handle);
  const [details,showDetails]=useState<string>();
  const [update,setUpdate]=useState(0);
  const req=useRef(0);
  const scroller=useRef<HTMLDivElement>(null);
  const scroll=useRef<{mode:'init'|'older'|'stay';height?:number;top?:number}>({mode:'init'});
  const names=useMemo(()=>new Map(groups.map(g=>[g.id,g])),[groups]);
  const sessions=catalog.filter(g=>g.name.toLocaleLowerCase().includes(session.trim().toLocaleLowerCase()));
  const reset=()=>{if(gallery)pick('');setFilter(false);setDates(false);search('');setCategory(defaultType);setSender(undefined);setStart('');setEnd('');};
  const jump=(id:string)=>{pick(id);reset();setFocus(undefined);setAction(undefined);};
  const filtered=!!(gallery&&selected||keyword.trim()||start||end||category!==defaultType||sender);
  const flow=chat&&!filtered;
  const query=useMemo<LibraryQuery>(()=>({groupId:selected||undefined,keyword:keyword.trim()||undefined,starred:area==='saved',
    category,...filterRange(start,end),senderId:sender?.id,limit:60}),[selected,keyword,area,category,start,end,sender]);
  const load=useCallback(async(side?:'before'|'after',cursor?:number)=>{
    if(!catalog.length)return;
    const turn=++req.current;
    setPending(true);setError('');
    if(start&&end&&start>end){setError('请选择早于结束日期的开始日期');setPending(false);return;}
    try{
      const next=await invokeCmd('library_page',{includePins:flow&&!!selected,query:{...query,...(side?{[side]:cursor}:{around:focus})}});
      if(turn!==req.current)return;
      const box=scroller.current;
      scroll.current=side&&box?{mode:side==='before'&&flow?'older':'stay',height:box.scrollHeight,top:box.scrollTop}:{mode:'init'};
      setPage(previous=>side?mergeMessages(previous,next,side):next);
    }catch(e){if(turn===req.current)setError(readableError(e));}
    finally{if(turn===req.current)setPending(false);}
  },[query,focus,flow,selected,start,end,catalog.length]);
  useEffect(()=>{
    setPage(emptyPage);setError('');setPending(true);
    const timer=window.setTimeout(()=>void load(),query.keyword?190:0);
    return ()=>{req.current++;window.clearTimeout(timer);};
  },[load,revision,update,query.keyword]);
  useLayoutEffect(()=>{
    const box=scroller.current;
    if(!box||!page.items.length)return;
    const pos=scroll.current;
    if(pos.mode==='older')box.scrollTop=(pos.top??0)+box.scrollHeight-(pos.height??0);
    else if(pos.mode==='init'){
      if(focus)box.querySelector('[data-focused=true]')?.scrollIntoView({block:'center'});
      else box.scrollTop=flow?box.scrollHeight:0;
    }
    scroll.current={mode:'stay'};
  },[page,focus,flow]);
  const resolved=selected||(focus?page.items[0]?.groupId:undefined);
  const current=resolved?names.get(resolved):undefined;
  const canSummarize=chat && current && !sender && category==='all' && keyword.trim().length<=80;
  const summaryLabel=canSummarize?'总结会话':'打开 AI 助手';
  const ask=()=>{
    if(!canSummarize){go('assistant',resolved);return;}
    const week=currentPeriod('7',end?new Date(end+'T12:00:00'):new Date());
    summarize({groupIds:[current.id],keyword:keyword.trim(),from:start||week.from!,to:end||week.to!});
  };
  const showFilters=filter||!chat;
  const canPick=(key:string)=>gallery?['photo','video'].includes(key):area==='records'?['payment','call','withdrawn','place','forward','applet','link','file'].includes(key):true;
  const more=(side:'after'|'before')=>void load(side,side==='before'?page.items.at(-1)?.id:page.items[0]?.id);
  const older=page.older&&<button className="lb-more" disabled={pending} onClick={()=>more('before')}>查看更早的消息</button>;
  const newer=page.newer&&<button className="lb-more" disabled={pending} onClick={()=>more('after')}><ArrowDown size={14}/>查看后续消息</button>;
  const star=async(m:LibraryMessage)=>{
    const turn=req.current;
    try{
      await invokeCmd('library_star',{id:m.id,enabled:!m.starred});
      if(turn!==req.current)return;
      setPage(p=>({...p,items:area==='saved'&&m.starred?p.items.filter(t=>t.id!==m.id):p.items.map(t=>t.id===m.id?{...t,starred:!m.starred}:t)}));
      notify(m.starred?'已取消收藏':'已加入本机收藏');
    }catch(e){notify(readableError(e));}
  };
  const copy=(text:string,label='正文')=>void navigator.clipboard.writeText(text).then(()=>notify('已复制'+label)).catch(()=>notify('剪贴板暂不可用，请选中文字复制'));
  const actions=(m:LibraryMessage)=><div className="lb-actions">
    {!flow&&<button className="lb-icon" aria-label="定位原话" title="定位原话" onClick={()=>go('chats',m.groupId,m.id)}><LocateFixed/></button>}
    {!m.withdrawn&&<>
      {m.textDecoded&&!(m.typeCode===34&&m.attachment&&/^\[语音(?: \d+s)?\]$/.test(m.text.trim()))&&
        <button className="lb-icon" aria-label="复制正文" title="复制正文" onClick={()=>copy(m.text)}><Copy/></button>}
      <button className="lb-icon" aria-label={m.starred?'取消收藏':'收藏原话'} title={m.starred?'取消收藏':'收藏原话'} onClick={()=>void star(m)}><Star fill={m.starred?'currentColor':'none'}/></button>
      {(m.hasTodo||!m.isSystem&&m.textDecoded)&&<button className="lb-icon" aria-label={m.hasTodo?'查看待办':'转为待办'} title={m.hasTodo?'查看待办':'转为待办'} onClick={()=>openActions(m)}><ListPlus/></button>}
    </>}
  </div>;
  const title=titles[area];
  const archives=area==='saved'?<button className="lib-btn" onClick={()=>go('favorites')}><Star/>微信收藏档案</button>:gallery?<button className="lib-btn" onClick={()=>go('files')}><Image/>本机媒体档案</button>:null;
  if(!catalog.length)return <section className="lb-empty"><MessageCircle size={32}/><h2>选择微信会话</h2><p>勾选群聊或私聊后，可在这里查看本机已读取的消息。</p><button className="lib-btn primary" onClick={settings}>连接微信与选择会话</button>{archives}</section>;
  return <div className="lb-chat">
    {chat&&<aside className="lb-sessions">
      <header><h1>{title}</h1><button title="刷新本机记录" aria-label="刷新本机记录" className="lb-icon" onClick={refresh}><RefreshCw className={busy?'lb-spinning':''}/></button></header>
      <label className="lb-find"><Search/><input aria-label="搜索会话" placeholder="搜索会话" value={session} onChange={e=>setSession(e.target.value)}/></label>
      <div className="lb-session-list">{sessions.map(g=><button key={g.id} data-selected={resolved===g.id} onClick={()=>jump(g.id)}>
        <Avatar group={names.get(g.id)?.kind==='group'} name={g.name} handle={g.avatar}/>
        <span><b>{g.name}</b><time>{localStamp(g.lastAt,true)}</time><small>{g.mine?'我：':''}{g.preview||'暂无消息'}</small></span>
      </button>)}{!sessions.length&&<p>没有找到此会话</p>}</div>
      <button className="lb-link" onClick={settings}>管理已选会话 <ChevronRight size={14}/></button>
    </aside>}
    <section className="lb-conversation">
      <header className="lb-toolbar">
        {focus&&<button className="lb-icon" aria-label="返回最新" title="返回最新" onClick={()=>jump(resolved||catalog[0]!.id)}><ArrowLeft/></button>}
        <div><h1>{chat&&current?<button className="lb-name" aria-label="会话详情" title={current.name+' · 会话详情'} onClick={()=>showDetails(current.id)}>
          <span>{current.name}</span><ChevronRight size={16}/>
        </button>:chat?'定位原话':title}</h1>
        <small>{chat?(current?.kind==='private'?'私聊':current?.memberCount?current.memberCount+' 人':'群聊')+' · 本机记录':area==='saved'?'在 WePulse 中标星的消息':gallery?'按日期浏览 · 连看已载入的本机附件':'在已选会话中查找'}</small></div>
        {archives}
        {area==='search'&&<button className="lib-btn" onClick={history}><History/>搜索记录</button>}
        {chat&&current?.kind==='group'&&<button className="lb-icon" aria-label="发言成员" title="发言成员" onClick={()=>go('contacts',resolved)}><UsersRound/></button>}
        {chat&&current&&<ChatCalendar groupId={current.id} revision={revision}
          at={page.items.find(m=>m.id===focus)?.sentAtLocal??catalog.find(g=>g.id===current.id)?.lastAt}
          locate={id=>go('chats',current.id,id)}/>}
        {chat&&<button className="lb-icon" data-on={showFilters} aria-label="会话内搜索" title="会话内搜索" onClick={()=>{if(focus)jump(resolved||catalog[0]!.id);if(filter)reset();else setFilter(true);}}><Search/></button>}
        <button className="lb-icon" aria-label="聊天分析" title="聊天分析" onClick={()=>go('analytics',resolved)}><ChartNoAxesCombined/></button>
        <button className="lb-icon" aria-label={summaryLabel} title={canSummarize?'总结会话 · 发送前核对范围':'打开 AI 助手，重新选择范围'} onClick={ask}><Sparkles/></button>
        <button className="lb-icon" aria-label="导出记录" title="导出记录" onClick={()=>go('export',resolved)}><Download/></button>
      </header>
      {flow&&!showFilters&&current?.kind==='group'&&page.pins?.[0]?.groupId===current.id&&
        <GroupPins key={current.id} pins={page.pins} scroller={scroller} locate={id=>go('chats',current.id,id)}/>}
      {showFilters&&<div className="lb-filters">
        <label className="lb-find"><Search/><input autoFocus aria-label="检索正文" placeholder={gallery?'输入消息关键词':chat?'搜索本会话正文或语音转写':'搜索正文或语音转写'} value={keyword} onChange={e=>search(e.target.value)}/></label>
        {(chat||area==='search')&&keyword.trim()&&<button className="lb-icon" aria-label="保存搜索" title="保存关键词和会话范围" onClick={()=>void saveSearch()}><BookmarkPlus/></button>}
        {!chat&&<select aria-label="选择会话" value={selected||''} onChange={e=>{pick(e.target.value);setSender(undefined);}}><option value="">全部会话</option>{catalog.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select>}
        <select aria-label="消息类型" value={category} onChange={e=>setCategory(e.target.value)}>
          {gallery&&<option value="media">照片与视频</option>}{Object.entries(categories).filter(([k])=>canPick(k)).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select>
        <button className="lb-icon" aria-label="选择日期" title="选择日期" data-on={!!(start||end||dates)} onClick={()=>setDates(v=>!v)}><CalendarDays/></button>
        {dates&&<div className="lb-dates"><DateField label="开始日期" value={start} change={setStart}/> 至 <DateField label="结束日期" value={end} change={setEnd}/></div>}
        {sender&&<button className="lib-btn" onClick={()=>setSender(undefined)}>{sender.name} <X size={13}/></button>}
        {filtered&&<button className="lb-link" onClick={reset}><SlidersHorizontal size={14}/> 重置</button>}
      </div>}
      {error&&<div className="lb-error" role="alert">{error}<button className="lb-link" onClick={()=>{if(focus)jump(catalog[0]!.id);else void load();}}>{focus?'返回会话':'重试'}</button></div>}
      <div className={'lb-scroll'+(flow?' lb-flow':'')+(gallery?' lb-gallery':'')} ref={scroller} aria-busy={pending}>
        {flow&&older}
        {!page.items.length&&!error&&<div className="lb-empty">{pending?<RefreshCw className="lb-spinning"/>:area==='saved'?<Star/>:gallery?<Image/>:<MessageCircle/>}
          <h3>{pending?'正在查找…':area==='saved'&&!filtered?'还没有收藏':filtered?'没有找到匹配的消息':'这里还没有记录'}</h3>
          {!pending&&(filtered?<button className="lb-link" onClick={reset}>清空筛选</button>:area==='saved'?<p>在聊天记录里点星标，就能把原话留在这里。</p>:chat?<button className="lb-link" onClick={settings}>检查微信连接与读取范围</button>:null)}</div>}
        {gallery?<Suspense fallback={<small role="status">正在打开媒体墙…</small>}>
          <MediaWall messages={page.items} keyword={keyword.trim()} actions={actions} archive={media}
            name={m=>names.get(m.groupId)?.name||'未知会话'} locate={m=>go('chats',m.groupId,m.id)}
            filterSender={m=>setSender({id:m.senderId!,name:m.mine?'我':m.senderName||'未署名'})}/>
        </Suspense>:(flow?[...page.items].reverse():page.items).map(m=>{
          const label=m.mine?'我':m.senderName||(m.isSystem?'系统消息':'未署名');
          const title=messageTitle(m);
          const quote=!m.withdrawn&&m.quotedId!=null&&<button className="lb-quote" aria-label="查看引用的原话"
            onClick={()=>go('chats',m.groupId,m.quotedId!)}>
            <span>{m.quote?.text?(m.quote.senderName?m.quote.senderName+'　':'')+m.quote.text:'查看引用的原话'}</span>
            <ChevronRight size={13}/>
          </button>;
          return <article key={m.id} data-mine={flow&&m.mine} data-focused={focus===m.id} className="lb-message">
            {flow&&<Avatar name={label} handle={m.avatar}/>}
            <div className="lb-body"><header>
              {!chat&&<b>{names.get(m.groupId)?.name}</b>}
              <button disabled={!m.senderId||m.withdrawn} title="只看此人" onClick={()=>{if(focus)jump(m.groupId);setFilter(true);setSender({id:m.senderId!,name:label});}}>{label}</button>
              <time title={new Date(m.sentAtLocal).toLocaleString()}>{localStamp(m.sentAtLocal)}</time>
              {m.hasTodo&&<button className="lb-linked-flag" onClick={()=>openActions(m)}><ListChecks size={14}/>已关联</button>}
              {m.starred&&<Star className="lb-star" size={13} fill="currentColor"/>}
            </header>
            {quoteAbove&&quote}
            {m.attachment&&!m.withdrawn&&<div className="lb-attachment"
              data-voice-result={!flow&&m.typeCode===34&&m.attachment.files.length===1&&!!m.attachment.files[0]?.transcript}>
              <Suspense fallback={<small>正在加载附件…</small>}><MediaGrid files={m.attachment.files} section="media" messageId={m.id}/></Suspense>
              {m.attachment.files.map((file,i)=>file.mime.startsWith('audio/')&&<div key={file.handle}>
                {file.transcript&&<div className="lb-transcript">
                  <small>语音转写</small>
                  <button className="lb-icon" title="复制转写" aria-label="复制转写" onClick={()=>copy(file.transcript!,'转写')}><Copy/></button>
                  <p title="已保存的附件转写不参与 AI 会话总结"><Match text={file.transcript} query={keyword.trim()}/></p>
                </div>}
                <button className="lb-link" onClick={()=>review({id:m.id,handle:file.handle})}>
                  {file.transcript?'校对转写':'语音转文字'}{m.attachment!.files.length>1?' · 附件 '+(i+1):''}
                </button>
              </div>)}
              <button className="lb-link" onClick={()=>media(m.attachment!.entryId)}>查看媒体档案 <ChevronRight size={13}/></button>
            </div>}
            {!m.withdrawn&&m.textDecoded&&m.card?<ChatCard card={m.card} query={keyword.trim()} copy={text=>copy(text,'链接')}/>:
            (!m.attachment||m.withdrawn||m.textDecoded&&m.text.trim()&&!/^\[(图片|视频|语音|表情)\]$/.test(m.text))&&<div className="lb-text" data-withdrawn={m.withdrawn}>
              <Match text={title} query={keyword.trim()}/>
            </div>}
            {!quoteAbove&&quote}</div>
            {actions(m)}
          </article>;
        })}
        {!flow&&older}{newer}
      </div>
    </section>
    {speaking&&audio&&<Suspense fallback={<small role="status">正在打开语音…</small>}>
      <VoiceReview key={audio.handle} section="media" messageId={speaking.id} close={()=>{
        review(undefined);
        if(voice?.changed&&query.keyword)setUpdate(n=>n+1);
      }}
        clips={[{file:audio,label:(speaking.mine?'我':speaking.senderName||'未署名')+' · '+localStamp(speaking.sentAtLocal)}]}
        changed={file=>{
          review({id:speaking.id,handle:file.handle,changed:true});
          setPage(prev=>({...prev,items:prev.items.map(m=>
            m.id===speaking.id&&m.attachment?{...m,attachment:{...m.attachment,
              files:m.attachment.files.map(f=>f.handle===file.handle?file:f)}}:m)}));
        }}/>
    </Suspense>}
    {action&&<MessageActions id={action.id} transcript={action.transcript} close={()=>setAction(undefined)} changed={()=>setUpdate(n=>n+1)} notify={notify}/>}
    {current&&details===current.id&&<Suspense fallback={<p role="status">正在打开会话详情…</p>}>
      <ConversationDetails key={current.id} group={current} avatar={catalog.find(g=>g.id===current.id)?.avatar}
        revision={revision} refresh={refresh} close={()=>showDetails(undefined)}
        locate={id=>go('chats',current.id,id)} analyze={()=>go('analytics',current.id)}/>
    </Suspense>}
  </div>;
}
