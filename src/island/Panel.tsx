/**
 * 常驻清单：
 * - 顶栏精简为 4 个高频常驻图标（新增 / 搜索 / 更多 / 收起），把低频入口收进「更多」菜单，快捷键照常可用。
 * - 默认全局搜索（可一键缩回当前分组），顶部伸手可点「全部逾期 / 等我拍板 / 等别人交付 / 客户在催 / 按项目」。
 * - 搜索框与新增框采用同步折叠容器，列表与输入框一起顺滑展开/收回，半途点击可平滑反向。
 * - 异常覆盖提示写清群名与缺口时长，支持「知道了」收起为轻提示、面板内直接补查或去微信核对。
 * - 内置可编辑、一键复制的「今日进展简报」。
 */

import React from 'react';
import {
  ArrowDownCircle,
  Check,
  Copy,
  FileSpreadsheet,
  LibraryBig,
  Layers,
  MoreHorizontal,
  Newspaper,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { ArticlesView } from '../components/ArticlesView';
import { EVT } from '../ipc/contract';
import { USE_MOCK, invokeCmd } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { nextTool, type PanelTool } from './panelTools';
import { type TriageLens } from './focusBridge';
import { saveAppearance, useAppearance } from '../skins/appearance';
import { getLook, names, skins } from '../skins/model';
import { updateGlassRowRay, useGlassRim } from '../skins/glassOptics';
import type { Bucket, CoverageView, IsoLocal, ReadStateView, TodoDetail as TodoDetailDto, TodoItem } from '../ipc/contract';
import { UI } from '../lib/labels';
import type { AppState, UndoEntry } from '../state/store';
import type { QuickAddOptions } from '../state/queries';
import { formatDateTime } from '../lib/format';
import { buildDailyBriefing, formatGapDuration, formatGapHeadline } from '../lib/briefing';
import { writeClipboard } from '../lib/clipboard';
import { ackGapKeys, gapSignature, usePmStore } from '../lib/pmMeta';
import { activeCount, pickFocusItems } from '../lib/focusPick';
import { InitialReview } from '../components/InitialReview';
import { GroupTabs } from '../components/GroupTabs';
import { TodoList } from '../components/TodoList';
import { TodoDetail } from '../components/TodoDetail';
import { QuickAdd } from '../components/QuickAdd';
import { UndoBar } from '../components/UndoBar';
import { EmptyState } from '../components/EmptyState';
import { ReadProgress } from '../components/ReadProgress';
import { ConnLamp, StatusLamp } from '../components/StatusLamp';
import type { PostponePreset } from '../components/PostponeMenu';

export interface PanelProps {
  state: AppState;
  localOnly: boolean;
  search: string | null;
  lens: TriageLens;
  onLensChange: (lens: TriageLens) => void;
  onSearch: (text: string | null) => void;
  onRetry: () => void;
  onCollapse: () => void;
  onDragStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  coverages: CoverageView[];
  onBucketChange: (bucket: Bucket) => void;
  onOpenDetail: (id: string) => void;
  onDismissBanner: () => void;
  onCloseDetail: () => void;
  onComplete: (id: string) => void;
  onUndo: (id: string, action: UndoEntry['action']) => void;
  onReopen: (id: string) => void;
  onClose: (id: string) => void;
  onPostpone: (id: string, preset?: PostponePreset, until?: string) => void;
  onNotMine: (id: string) => void;
  onIgnoreKind: (id: string, scope: 'group' | 'account') => void;
  onIsMine: (id: string) => void;
  onTransferToFollowUp: (id: string, assignee: string, nextCheckAt?: string) => void;
  onDropTransfer: (id: string, assignee: string, reason?: string) => void;
  onRejectTransfer: (id: string) => void;
  onLogUrge: (id: string, note: string, newDueAt?: string, nextCheckAt?: string) => Promise<void>;
  onPinNote: (id: string, pinned: boolean) => void;
  onUpdate: (
    id: string,
    patch: { title?: string; dueAtLocal?: string; dueHasClock?: boolean; note?: string; pinToTop?: boolean },
  ) => Promise<TodoDetailDto | null>;
  onQuickAdd: (title: string, options?: QuickAddOptions) => Promise<boolean>;
  onDraftChange: (value: string) => void;
  onReadNow: () => void;
  onBackfillGap: (groupId: string, from: IsoLocal, to: IsoLocal) => void;
  onCancelRead: (runId: string) => void;
  onToastDone: (id: string) => Promise<boolean>;
  onToastLater: (id: string) => Promise<boolean>;
  onDismissToast: () => void;
  undoStackCount?: number;
  onDismissUndo: () => void;
  onOpenSettings: (section?: string) => void;
  onOpenGapInSettings: (groupId: string, from: string, to: string) => void;
  onboardEntry?: {
    dismiss: string;
    onOpen: () => void;
    onDismiss: () => void;
  };
  updateNotice?: {
    version: string;
    body?: string;
    phase: 'available' | 'downloading' | 'installing' | 'error';
    progressText: string;
    ratio: number | null;
    error?: string;
    onInstall: () => void;
    onDismissOnce: () => void;
    onIgnore: () => void;
  };
}

export function Panel(props: PanelProps): React.ReactElement {
  const { state, search, onSearch, lens, onLensChange } = props;
  const prefs = useAppearance();
  const pm = usePmStore();
  const [peek, setPeek] = React.useState(false);
  const [searchScope, setSearchScope] = React.useState<'all' | 'bucket'>('all');
  const [inspectingGap, setInspectingGap] = React.useState<CoverageView | null>(null);
  const [simpleExpanded, setSimpleExpanded] = React.useState(false);
  const [briefingDraft, setBriefingDraft] = React.useState('');
  const [briefingCopied, setBriefingCopied] = React.useState(false);
  const [hint, setHint] = React.useState('');
  const hintTimer = React.useRef<number | undefined>(undefined);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const rimRef = React.useRef<HTMLCanvasElement>(null);
  const moreDialogRef = React.useRef<HTMLDialogElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const panelLook = getLook(prefs, 'panel');

  useGlassRim(panelRef, rimRef, prefs.skin === 'glass', panelLook.light);
  const toggleDetailed = () => saveAppearance({ ...prefs, detailed: !prefs.detailed });
  const flashHint = React.useCallback((text: string, ms = 2800) => {
    window.clearTimeout(hintTimer.current);
    setHint(text);
    hintTimer.current = window.setTimeout(() => setHint(''), ms);
  }, []);

  React.useEffect(() => () => window.clearTimeout(hintTimer.current), []);

  // 纯文字成功确认提示（如「已撤销」）2.6s 自动消退；错误/警告与带操作按钮的横幅保持常驻
  React.useEffect(() => {
    if (!state.banner || state.banner.tone !== 'neutral' || state.banner.actionLabel) return;
    const t = window.setTimeout(() => props.onDismissBanner(), 2600);
    return () => window.clearTimeout(t);
  }, [state.banner, props.onDismissBanner]);
  // 不再在每次进清单时自动弹出底部教学浮条：右上角已有明面「极简 / 全部」切换，减少打扰。

  const [tool, setTool] = React.useState<PanelTool>(() => {
    if (typeof window !== 'undefined') {
      const viewParam = new URLSearchParams(window.location.search).get('view');
      if (viewParam === 'articles' || viewParam === 'briefing' || viewParam === 'search' || viewParam === 'add') {
        return viewParam;
      }
    }
    return USE_MOCK && new URLSearchParams(location.search).get('mock') === 'articles' ? 'articles' : null;
  });
  const detailOpen =
    state.detail.kind === 'ready' || state.detail.kind === 'loading' || state.detail.kind === 'error';

  const allPool = state.allTodos.length > 0 ? state.allTodos : state.todos;
  const activePool = React.useMemo(
    () => allPool.filter((t) => !['done', 'closed', 'archived', 'rejected'].includes(t.status)),
    [allPool],
  );
  const overdueAll = React.useMemo(
    () => activePool.filter((t) => (t.overdueMinutes ?? 0) > 0),
    [activePool],
  );
  const decisionAll = React.useMemo(
    () =>
      activePool.filter(
        (t) =>
          t.status === 'confirmPending' ||
          t.status === 'suspectDone' ||
          t.status === 'suspectTransferred' ||
          t.ownerKind === 'unknown' ||
          Boolean(pm.todos[t.id]?.blocking?.active),
      ),
    [activePool, pm.todos],
  );
  const followUpAll = React.useMemo(
    () => activePool.filter((t) => t.bucket === 'followUp' || t.ownerKind === 'other'),
    [activePool],
  );
  const clientAll = React.useMemo(
    () =>
      activePool.filter(
        (t) =>
          pm.todos[t.id]?.clientUrgent ||
          Boolean(t.groupName && /客户|合同|试点|商务/.test(t.groupName)),
      ),
    [activePool, pm.todos],
  );

  const query = search?.trim().normalize('NFKC').toLocaleLowerCase() ?? '';

  const baseList = React.useMemo(() => {
    if (query) {
      const source = searchScope === 'all' ? allPool : state.todos;
      return source.filter((todo) => {
        const meta = pm.todos[todo.id];
        const fields = [
          todo.title,
          todo.groupName,
          todo.ownerName,
          meta?.versionTag,
          meta?.handoff?.assignee,
          meta?.blocking?.reason,
          ...todo.sources.map((s) => s.quoteText),
        ];
        return fields.some((text) => text?.normalize('NFKC').toLocaleLowerCase().includes(query));
      });
    }
    if (lens === 'overdue') return overdueAll;
    if (lens === 'decision') return decisionAll;
    if (lens === 'followUp') return followUpAll;
    if (lens === 'client') return clientAll;
    if (lens === 'projects') return allPool;
    return state.todos;
  }, [query, searchScope, allPool, state.todos, pm.todos, lens, overdueAll, decisionAll, followUpAll, clientAll]);

  // 极简视图跨分组挑最要紧的 6 件事；搜索时显示全部匹配项
  const simpleItems = React.useMemo(() => {
    if (query) return baseList;
    const source =
      lens === 'overdue' ? overdueAll :
      lens === 'decision' ? decisionAll :
      lens === 'followUp' ? followUpAll :
      lens === 'client' ? clientAll : allPool;
    return pickFocusItems(source, pm, simpleExpanded ? 999 : 6);
  }, [query, baseList, lens, overdueAll, decisionAll, followUpAll, clientAll, allPool, pm, simpleExpanded]);

  const simpleRest = query || simpleExpanded
    ? 0
    : Math.max(0, activeCount(lens === 'all' ? allPool : baseList) - simpleItems.length);

  const LENS_LABEL: Record<TriageLens, string> = {
    all: '',
    overdue: '已过期',
    decision: '等我拍板',
    followUp: '等别人交付',
    client: '客户在催',
    projects: '按项目汇总',
  };

  // 短等待不闪「正在读取清单…」：仅在确实空列表且超过 220ms 时才展示加载文案
  const [delayedLoading, setDelayedLoading] = React.useState(false);
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    setDelayedLoading(false);
    setSlow(false);
    if (!state.loading) return;
    const t1 = window.setTimeout(() => setDelayedLoading(true), 220);
    const t2 = window.setTimeout(() => setSlow(true), 4000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [state.loading, state.bucket]);

  const read: ReadStateView | null = state.read;
  const coverageIssues = props.localOnly
    ? []
    : props.coverages.filter((c) => c.lastError || c.gaps.length || !c.coveredTo);

  const currentGapKeys = React.useMemo(() => {
    const keys: string[] = [];
    for (const cov of coverageIssues) {
      if (cov.gaps.length) {
        cov.gaps.forEach((g) => keys.push(gapSignature(cov.groupId, g.from, g.to)));
      } else {
        keys.push(gapSignature(cov.groupId, cov.coveredTo ?? 'none', cov.lastError?.code ?? 'err'));
      }
    }
    return keys;
  }, [coverageIssues]);

  const hasUnackedGap = currentGapKeys.some((k) => !pm.ackedGapKeys.includes(k));
  const primaryIssue = coverageIssues[0];
  const primaryGap = primaryIssue?.gaps[0];

  const briefingSummary = React.useMemo(
    () => buildDailyBriefing(allPool, props.coverages, pm),
    [allPool, props.coverages, pm],
  );

  React.useEffect(() => {
    if (tool === 'briefing') {
      setBriefingDraft(briefingSummary.text);
      setBriefingCopied(false);
    }
  }, [tool, briefingSummary.text]);

  const { onCloseDetail, onCollapse } = props;
  const select = React.useCallback(
    (target: PanelTool, shortcut = false) => {
      const next = nextTool(tool, target, shortcut);
      if (detailOpen) onCloseDetail();
      setTool(next);
      onSearch(next === 'search' ? search ?? '' : null);
      // 抽屉收起后焦点若仍留在折叠隐藏的 input 内，会把后续 D / N / 方向键当成输入文字吞掉，必须主动交还焦点
      if (next === null && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (next === 'search') {
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (next === 'add') {
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.wp-quickadd input')?.focus());
      }
    },
    [tool, detailOpen, onCloseDetail, onSearch, search],
  );

  const selectRef = React.useRef(select);
  selectRef.current = select;
  const openRef = React.useRef(props.onOpenDetail);
  openRef.current = props.onOpenDetail;
  React.useEffect(
    () => listenEvent(EVT.selectView, ({ view, todoId }) => {
      selectRef.current(view === 'articles' ? 'articles' : null, true);
      if (todoId) openRef.current(todoId);
    }),
    [],
  );

  React.useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const target = e.target as HTMLElement;
      // 下拉选择器、右键菜单、推迟菜单等自绘浮层打开时，快捷键交由浮层自身处理，绝不穿透误触清单
      if (target.closest('button.wp-sselect, dialog.wp-row-menu, dialog.wp-postpone') || document.querySelector('dialog.wp-import[open]')) return;
      // 任何弹窗菜单/下拉打开时，快捷键与 Esc 全部交给浮层自身处理，绝不截胡原生 Esc 关弹窗或穿透改清单
      if (document.querySelector('dialog[open]') || document.querySelector('.wp-sselect-pop')) return;
      const editing = target.closest('input,textarea,select,[contenteditable=true]');
      if (!editing && !e.ctrlKey && !e.metaKey && e.key === 'Alt' && !detailOpen && tool !== 'articles' && tool !== 'briefing') {
        setPeek(true);
        return;
      }
      if (!editing && !e.altKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        if (e.ctrlKey && k === 'z' && state.undo) {
          e.preventDefault();
          props.onUndo(state.undo.id, state.undo.action);
          return;
        }
        if (!e.ctrlKey && !detailOpen && tool !== 'articles' && tool !== 'briefing') {
          if (k === 'd') {
            e.preventDefault();
            toggleDetailed();
            return;
          }
          if (k === 'n') {
            e.preventDefault();
            select('add', true);
            return;
          }
          if (k === ' ' && !target.closest('button')) {
            e.preventDefault();
            setPeek(true);
            return;
          }
          if (k.startsWith('arrow') && !target.closest('.wp-tabs,.wp-row-actions,.wp-triage')) {
            const titles = [...document.querySelectorAll<HTMLButtonElement>('.wp-row-title')];
            if (!titles.length) return;
            e.preventDefault();
            const i = titles.indexOf(document.activeElement as HTMLButtonElement);
            const across = k === 'arrowleft' || k === 'arrowright';
            const row = titles[i]?.closest('.wp-row');
            const two =
              prefs.skin === 'print' &&
              row &&
              [row.nextElementSibling, row.previousElementSibling].some(
                (sibling) => sibling?.getBoundingClientRect().top === row.getBoundingClientRect().top,
              );
            const rtl = !!target.closest('.wp-vertical') && across;
            const step = (!across && two ? 2 : 1) * (k === 'arrowup' || k === 'arrowleft' ? -1 : 1) * (rtl ? -1 : 1);
            titles[i < 0 ? 0 : Math.min(titles.length - 1, Math.max(0, i + step))]?.focus();
            return;
          }
        }
      }
      if (e.ctrlKey && ['f', 'n'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        select(e.key.toLowerCase() === 'f' ? 'search' : 'add', true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (inspectingGap) setInspectingGap(null);
        else if (detailOpen) onCloseDetail();
        else if (tool) select(null);
        else if (lens !== 'all') onLensChange('all');
        else onCollapse();
      }
    }
    window.addEventListener('keydown', key);
    const release = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Alt') setPeek(false);
    };
    const blur = () => {
      setPeek(false);
    };
    window.addEventListener('keyup', release);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', blur);
    };
  });

  const problem = !props.localOnly && state.view && state.view.conn !== 'ok' ? state.view : null;
  const searchOpen = tool === 'search' || search != null;
  const addOpen = tool === 'add';

  const headerTitle =
    tool === 'articles'
      ? '公众号文章'
      : tool === 'briefing'
        ? '今日简报'
        : detailOpen
          ? '详情'
          : lens === 'overdue'
            ? '全部已过期'
            : lens === 'projects'
              ? '全部项目'
              : '待办';

  return (
    <div
      ref={panelRef}
      className={
        'wp-panel' +
        (!prefs.detailed && !peek ? ' wp-simple' : '') +
        (peek ? ' wp-peeking' : '')
      }
      onPointerMove={(e) => {
        if (prefs.skin === 'glass' && e.pointerType !== 'touch') updateGlassRowRay(e.target, e.clientX);
      }}
      role="dialog"
      aria-label={`${UI.appName} 待办清单`}
    >
      {prefs.skin === 'glass' && <canvas ref={rimRef} className="wp-rim-canvas" aria-hidden="true" />}

      {/* 精简顶栏：标题 + 显眼的极简/全部切换 + 4 个小图标 */}
      <header
        className="wp-panel-head"
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          e.preventDefault();
          moreDialogRef.current?.showModal();
        }}
      >
        {prefs.skin === 'paper' && (
          <button
            type="button"
            className="wp-ribbon"
            aria-label="书签切换视图"
            title="拨动书签切换极简 / 全部 (D)"
            onClick={() => { setSimpleExpanded(false); toggleDetailed(); }}
          />
        )}
        <div className="wp-title-grip" onPointerDown={props.onDragStart} title="按住这里拖动清单">
          {(tool === 'articles' || tool === 'briefing') && !detailOpen && (
            <button
              type="button"
              className="wp-back-chip"
              aria-label="返回待办清单"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => select(null)}
            >
              ‹ 返回
            </button>
          )}
          <span className="wp-title-label">{headerTitle}</span>
          {!detailOpen && tool !== 'articles' && tool !== 'briefing' && (
            <button
              type="button"
              className="wp-view-switch"
              role="group"
              aria-label="切换极简视图或全部视图"
              title="极简只看最要紧的几件，全部看完整清单（快捷键 D）"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={toggleDetailed}
            >
              <span className={!prefs.detailed ? 'is-on' : ''} aria-pressed={!prefs.detailed}>极简</span>
              <span className={prefs.detailed ? 'is-on' : ''} aria-pressed={prefs.detailed}>全部</span>
            </button>
          )}
          {!problem &&
            (state.view && !props.localOnly ? (
              <ConnLamp
                conn={state.view.conn}
                reading={!!read?.running || state.view.reading}
                paused={state.view.paused}
                modelPending={state.view.modelPending}
              />
            ) : (
              <span className="wp-conn" data-normal={!read?.running && !state.view?.paused}>
                <StatusLamp
                  tone="neutral"
                  text={read?.running ? '读取中' : state.view?.paused ? '已暂停' : ''}
                />
              </span>
            ))}
          {!detailOpen && tool !== 'articles' && tool !== 'briefing' && primaryIssue && hasUnackedGap && (
            <button
              type="button"
              className="wp-gap-bead"
              aria-label={`有未核对的消息时段，点击查看补查`}
              title={`${formatGapHeadline(primaryIssue, primaryGap)} · 点击处理`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setInspectingGap(primaryIssue)}
            >
              <span aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="wp-panel-head-right" role="toolbar" aria-label="清单工具">
          {!detailOpen && tool !== 'articles' && tool !== 'briefing' ? (
            <>
              <button
                type="button"
                className="wp-icon-btn"
                data-tip="新增待办"
                data-kbd="Ctrl+N"
                aria-label="新增待办"
                aria-expanded={addOpen}
                onClick={() => select('add')}
              >
                <Plus aria-hidden="true" size={18} />
              </button>
              <button
                type="button"
                className="wp-icon-btn"
                data-tip="搜索全部"
                data-kbd="Ctrl+F"
                aria-label="搜索待办"
                aria-expanded={searchOpen}
                onClick={() => select('search')}
              >
                <Search aria-hidden="true" size={16} />
              </button>
              <button
                type="button"
                className="wp-icon-btn"
                data-tip="更多工具"
                aria-label="更多工具与视图"
                aria-haspopup="menu"
                onClick={() => moreDialogRef.current?.showModal()}
              >
                <MoreHorizontal aria-hidden="true" size={17} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="wp-icon-btn wp-icon-btn--close"
            data-tip="收起清单"
            data-kbd="Esc"
            aria-label="收起清单"
            onClick={onCollapse}
          >
            <X aria-hidden="true" size={17} />
          </button>
        </div>

        {/* 低频工具统一收纳：简报 / 文章 / 手动读取 / 视角与汇总 / 换肤圆点 / 设置 */}
        <dialog
          ref={moreDialogRef}
          className="wp-more wp-panel-more"
          aria-label="更多工具"
          onClick={(e) => {
            const target = e.target as Element;
            if (target.closest('button') && !target.closest('[data-keep-open]')) {
              moreDialogRef.current?.close();
              return;
            }
            if (e.target !== e.currentTarget) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
              moreDialogRef.current?.close();
            }
          }}
        >
          <button type="button" className="wp-menu-item" onClick={() => select(tool === 'briefing' ? null : 'briefing')}>
            <FileSpreadsheet aria-hidden="true" size={15} />
            {tool === 'briefing' ? '返回待办清单' : '今日小结'}
          </button>
          <button type="button" className="wp-menu-item" onClick={() => void invokeCmd('library_open', {}).catch(() => props.onOpenSettings('history'))}>
            <LibraryBig aria-hidden="true" size={15} />
            微信与待办
          </button>
          <button type="button" className="wp-menu-item" onClick={() => props.onOpenSettings('history')}>
            <Search aria-hidden="true" size={15} />
            查原话与待回复
          </button>
          <button type="button" className="wp-menu-item" onClick={() => select(tool === 'articles' ? null : 'articles')}>
            <Newspaper aria-hidden="true" size={15} />
            {tool === 'articles' ? '返回待办清单' : '公众号文章'}
          </button>
          <button type="button" className="wp-menu-item" disabled={read?.running} onClick={props.onReadNow}>
            <RefreshCw aria-hidden="true" className={read?.running ? 'wp-spin' : ''} size={15} />
            {read?.running ? '正在读取…' : '手动读一次微信'}
          </button>
          <button type="button" className="wp-menu-item" onClick={() => onLensChange(lens === 'projects' ? 'all' : 'projects')}>
            <Layers aria-hidden="true" size={15} />
            {lens === 'projects' ? '返回普通列表' : '按群看看进度'}
          </button>
          <div className="wp-more-skins" data-keep-open="true" role="group" aria-label="换个皮肤">
            <span>皮肤</span>
            <div>
              {names.map((id) => (
                <button
                  key={id}
                  type="button"
                  data-swatch={id}
                  aria-pressed={prefs.skin === id}
                  title={skins[id].name}
                  aria-label={'换成' + skins[id].name}
                  onClick={() => {
                    saveAppearance({ ...prefs, skin: id });
                  }}
                >
                  <i aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>
          <div className="wp-menu-sep" />
          <button type="button" className="wp-menu-item" onClick={() => props.onOpenSettings('display')}>
            <Settings2 aria-hidden="true" size={15} />
            外观与设置
          </button>
        </dialog>
      </header>

      {state.banner ? (
        <div
          className={`wp-banner wp-banner--${state.banner.tone}`}
          role="status"
          title={[state.banner.text, state.banner.nextAction].filter(Boolean).join(' ')}
        >
          <span>
            {state.banner.text} {state.banner.nextAction}
          </span>
          {state.banner.actionLabel && state.banner.actionTodoId && (
            <button
              type="button"
              className="wp-btn wp-btn--ghost wp-btn--tiny"
              onClick={() => {
                const targetId = state.banner!.actionTodoId!;
                props.onDismissBanner();
                props.onOpenDetail(targetId);
              }}
            >
              {state.banner.actionLabel}
            </button>
          )}
          <button type="button" className="wp-icon-btn" aria-label="关闭提示" onClick={props.onDismissBanner}>
            ×
          </button>
        </div>
      ) : null}

      <div className="wp-notices">
        {/* 实时到点提醒卡（短时提醒与跟进提醒均可在清单内即时确认） */}
        {state.toast && (
          <div className="wp-inline-remind" role="status">
            <span className="wp-inline-remind-dot" aria-hidden="true" />
            <button
              type="button"
              className="wp-inline-remind-title"
              onClick={() => {
                const id = state.toast?.todoId;
                props.onDismissToast();
                if (id) props.onOpenDetail(id);
              }}
            >
              {state.toast.title}
            </button>
            <span className="wp-inline-remind-acts">
              <button type="button" className="wp-text-act" onClick={() => void props.onToastDone(state.toast!.todoId)}>完成</button>
              <button type="button" className="wp-text-act wp-text-act--muted" onClick={() => void props.onToastLater(state.toast!.todoId)}>1小时后再提</button>
              <button type="button" className="wp-icon-btn wp-icon-btn--tiny" aria-label="关闭提醒" onClick={props.onDismissToast}>
                <X aria-hidden="true" size={12} />
              </button>
            </span>
          </div>
        )}

        {props.updateNotice && (
          <div className="wp-update-bar" role="status" title={props.updateNotice.body || undefined}>
            <div className="wp-update-bar-row">
              <span className="wp-update-bar-title">
                <ArrowDownCircle aria-hidden="true" size={14} />
                <span>
                  {props.updateNotice.phase === 'available'
                    ? `发现新版本 v${props.updateNotice.version}`
                    : props.updateNotice.phase === 'error'
                      ? `更新 v${props.updateNotice.version} 失败`
                      : props.updateNotice.progressText}
                </span>
              </span>
              {props.updateNotice.phase === 'available' ? (
                <span className="wp-update-bar-actions">
                  <button type="button" className="wp-update-act wp-update-act--primary" onClick={props.updateNotice.onInstall}>
                    立即更新
                  </button>
                  <button type="button" className="wp-update-act" onClick={props.updateNotice.onIgnore} title="不再提示这个版本">
                    忽略
                  </button>
                  <button type="button" className="wp-update-close" aria-label="暂不更新" title="暂不更新" onClick={props.updateNotice.onDismissOnce}>
                    <X aria-hidden="true" size={12} />
                  </button>
                </span>
              ) : props.updateNotice.phase === 'error' ? (
                <span className="wp-update-bar-actions">
                  <button type="button" className="wp-update-act wp-update-act--primary" onClick={props.updateNotice.onInstall}>
                    重试
                  </button>
                  <button type="button" className="wp-update-close" aria-label="关闭" onClick={props.updateNotice.onDismissOnce}>
                    <X aria-hidden="true" size={12} />
                  </button>
                </span>
              ) : null}
            </div>
            {props.updateNotice.phase === 'error' && props.updateNotice.error ? (
              <div className="wp-update-bar-sub">{props.updateNotice.error}</div>
            ) : props.updateNotice.phase === 'available' && props.updateNotice.body ? (
              <div className="wp-update-bar-sub">{props.updateNotice.body.split('\n')[0]}</div>
            ) : props.updateNotice.phase === 'downloading' || props.updateNotice.phase === 'installing' ? (
              <div className="wp-update-bar-track" aria-hidden="true">
                <div
                  className={`wp-update-bar-fill ${props.updateNotice.ratio == null ? 'wp-update-bar-fill--indeterminate' : ''}`}
                  style={props.updateNotice.ratio != null ? { transform: `scaleX(${props.updateNotice.ratio})` } : undefined}
                />
              </div>
            ) : null}
          </div>
        )}

        {problem && !detailOpen && (
          <button type="button" onClick={() => props.onOpenSettings('wechat')} className="wp-connection-link">
            <ConnLamp
              conn={problem.conn}
              reading={problem.reading}
              paused={problem.paused}
              modelPending={problem.modelPending}
            />
            <span>去设置里看看</span>
          </button>
        )}

        {read?.running ? <ReadProgress read={read} onCancel={props.onCancelRead} /> : null}

        {!detailOpen &&
          tool !== 'articles' &&
          tool !== 'briefing' &&
          props.onboardEntry &&
          !state.todos.length && (
            <div className="wp-onboard-entry">
              <button type="button" onClick={props.onboardEntry.onOpen}>
                选择群聊，让 AI 自动整理待办
              </button>
              <button type="button" aria-label={props.onboardEntry.dismiss} onClick={props.onboardEntry.onDismiss}>
                <X aria-hidden="true" size={13} />
              </button>
            </div>
          )}

        {/* 缺口直达补查抽屉（无需进设置绕三层） */}
        {inspectingGap && (
          <div className="wp-gap-drawer" role="region" aria-label="未核对时段处理">
            <div className="wp-gap-drawer-head">
              <strong>{inspectingGap.groupName} · 未核对时段</strong>
              <button
                type="button"
                className="wp-icon-btn wp-icon-btn--tiny"
                aria-label="关闭缺口面板"
                onClick={() => setInspectingGap(null)}
              >
                <X aria-hidden="true" size={13} />
              </button>
            </div>
            {inspectingGap.gaps.map((g, idx) => (
              <div key={idx} className="wp-gap-drawer-body">
                <div className="wp-gap-range">
                  时段：{formatDateTime(g.from)} 至 {formatDateTime(g.to)}（共 {formatGapDuration(g.from, g.to)}）
                </div>
                <div className="wp-gap-reason">
                  {g.reason || '本机未同步到这段聊天记录，未核对时段不能视为项目没有新进展。'}
                </div>
                <div className="wp-gap-drawer-acts">
                  <button
                    type="button"
                    className="wp-btn wp-btn--primary wp-btn--tiny"
                    disabled={read?.running}
                    onClick={() => {
                      props.onBackfillGap(inspectingGap.groupId, g.from, g.to);
                    }}
                  >
                    直接补查这段
                  </button>
                  <button
                    type="button"
                    className="wp-btn wp-btn--ghost wp-btn--tiny"
                    onClick={() => {
                      void writeClipboard(`${inspectingGap.groupName}（${formatDateTime(g.from)}–${formatDateTime(g.to)}）`).then(
                        () => flashHint('已复制群名与缺口时段，可直接去微信核对', 2800),
                      );
                    }}
                  >
                    <Copy aria-hidden="true" size={12} />
                    复制去微信核对
                  </button>
                  <button
                    type="button"
                    className="wp-text-act"
                    onClick={() => {
                      ackGapKeys([gapSignature(inspectingGap.groupId, g.from, g.to)]);
                      setInspectingGap(null);
                    }}
                  >
                    已核对，收起
                  </button>
                  <button
                    type="button"
                    className="wp-text-act"
                    onClick={() => {
                      setInspectingGap(null);
                      props.onOpenGapInSettings(inspectingGap.groupId, g.from, g.to);
                    }}
                  >
                    设置中查看全部
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 主体：公众号 / 简报 / 详情 / 清单 */}
      {tool === 'articles' ? (
        <div className="wp-panel-body">
          <ArticlesView />
        </div>
      ) : tool === 'briefing' ? (
        <div className="wp-panel-body">
          <section className="wp-briefing" aria-label="今日项目进展简报">
            <div className="wp-briefing-head">
              <div>
                <div className="wp-briefing-lead">明天第一件事优先找：{briefingSummary.tomorrowFirstTarget}</div>
                <div className="wp-briefing-sub">
                  已汇总活跃项目、待核实证据与 {briefingSummary.unverifiedCount} 段未核对消息，可直接修改后复制去开会。
                </div>
              </div>
            </div>
            <textarea
              className="wp-briefing-editor"
              rows={6}
              aria-label="可编辑进展简报" 
              value={briefingDraft}
              onChange={(e) => {
                setBriefingDraft(e.target.value);
                setBriefingCopied(false);
              }}
            />
            <div className="wp-briefing-actions">
              <button
                type="button"
                className="wp-btn wp-btn--primary wp-btn--tiny"
                onClick={() => {
                  void writeClipboard(briefingDraft).then((ok) => {
                    setBriefingCopied(ok);
                    flashHint(ok ? '进展简报已复制' : UI.copyFailed, 2400);
                  });
                }}
              >
                {briefingCopied ? <Check aria-hidden="true" size={13} /> : <Copy aria-hidden="true" size={13} />}
                {briefingCopied ? '已复制简报' : '复制简报'}
              </button>
              <button
                type="button"
                className="wp-btn wp-btn--ghost wp-btn--tiny"
                onClick={() => {
                  setBriefingDraft(briefingSummary.text);
                  setBriefingCopied(false);
                }}
              >
                重新生成
              </button>
            </div>
          </section>
        </div>
      ) : detailOpen ? (
        <div className="wp-panel-body wp-panel-body--detail">
          {state.detail.kind === 'loading' ? (
            <div className="wp-muted wp-loading">正在打开…</div>
          ) : null}
          {state.detail.kind === 'error' ? (
            <div className="wp-error">
              <div>{state.detail.error.userMessage}</div>
              <div className="wp-error-next">{state.detail.error.nextAction}</div>
              <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={props.onCloseDetail}>
                {UI.backToList}
              </button>
            </div>
          ) : null}
          {state.detail.kind === 'ready' ? (
            <TodoDetail
              key={state.detail.detail.id}
              detail={state.detail.detail}
              onBack={props.onCloseDetail}
              onComplete={props.onComplete}
              onUndo={(id) => props.onUndo(id, 'undo')}
              onReopen={props.onReopen}
              onClose={props.onClose}
              onPostpone={props.onPostpone}
              onNotMine={props.onNotMine}
              onIgnoreKind={props.onIgnoreKind}
              onPinNote={props.onPinNote}
              onTransferToFollowUp={props.onTransferToFollowUp}
              onDropTransfer={props.onDropTransfer}
              onRejectTransfer={props.onRejectTransfer}
              onLogUrge={props.onLogUrge}
              onUpdate={props.onUpdate}
            />
          ) : null}
        </div>
      ) : (
        <>
          {/* 外部带入的视角（如从灵动岛「已过期」点进来）只给一行可关闭的轻提示，不铺满筛选按钮 */}
          {lens !== 'all' && (
            <div className="wp-lens-notice">
              <span>只看：{LENS_LABEL[lens]}</span>
              <button type="button" onClick={() => onLensChange('all')} aria-label="取消视角筛选">
                返回全部 <X aria-hidden="true" size={12} />
              </button>
            </div>
          )}

          {prefs.detailed && lens === 'all' && !query && (
            <GroupTabs active={state.bucket} counts={state.counts} onChange={(b) => { setSimpleExpanded(false); props.onBucketChange(b); }} />
          )}

          {/* 同步高度折叠的新增抽屉（无单帧跳位，半途可反向） */}
          <div className="wp-collapse-drawer" data-open={addOpen ? 'true' : 'false'} aria-hidden={!addOpen}>
            <div className="wp-collapse-inner">
              {addOpen && (
                <QuickAdd
                  draft={state.draft}
                  onDraftChange={props.onDraftChange}
                  onSubmit={async (title, options) => {
                    const saved = await props.onQuickAdd(title, options);
                    if (saved) setTool((current) => (current === 'add' ? null : current));
                    return saved;
                  }}
                />
              )}
            </div>
          </div>

          {/* 同步高度折叠的全局搜索抽屉：输入框与列表同步展开收回，半途反向无跳位 */}
          <div className="wp-collapse-drawer" data-open={searchOpen ? 'true' : 'false'} aria-hidden={!searchOpen}>
            <div className="wp-collapse-inner">
              <div className="wp-find">
                <Search aria-hidden="true" size={15} />
                <input
                  ref={searchInputRef}
                  tabIndex={searchOpen ? 0 : -1}
                  aria-label="搜索全部待办"
                  placeholder={searchScope === 'all' ? '搜全部群、项目、交付物或负责人' : '仅搜当前分组'}
                  value={search ?? ''}
                  onChange={(e) => onSearch(e.currentTarget.value)}
                  maxLength={120}
                />
                <button
                  type="button"
                  className="wp-scope-toggle"
                  tabIndex={searchOpen ? 0 : -1}
                  onClick={() => setSearchScope((s) => (s === 'all' ? 'bucket' : 'all'))}
                  title="默认搜全部分组，可缩小到当前分组"
                >
                  {searchScope === 'all' ? '全部' : '当前组'}
                </button>
                <span role="status" className="wp-find-count">
                  {baseList.length} 条
                </span>
                <button
                  type="button"
                  className="wp-icon-btn"
                  tabIndex={searchOpen ? 0 : -1}
                  aria-label="关闭筛选"
                  onClick={() => select(null)}
                >
                  <X aria-hidden="true" size={15} />
                </button>
              </div>
            </div>
          </div>

          <div className="wp-panel-body">
            {prefs.detailed && !props.localOnly && state.bucket === 'mine' && lens === 'all' && !query && <InitialReview />}
            {delayedLoading && baseList.length === 0 ? (
              <div className="wp-muted wp-loading" role="status">
                {slow ? (
                  <>
                    读取用时较长{' '}
                    <button type="button" className="wp-btn wp-btn--ghost" onClick={props.onRetry}>
                      重新加载
                    </button>
                  </>
                ) : (
                  '正在读取清单…'
                )}
              </div>
            ) : state.listError && baseList.length === 0 ? (
              <div className="wp-error" role="alert">
                <p>{state.listError.userMessage || '暂时无法读取清单'}</p>
                <p>{state.listError.nextAction}</p>
                <button type="button" className="wp-btn wp-btn--ghost" onClick={props.onRetry}>
                  重新加载
                </button>
              </div>
            ) : query && !baseList.length ? (
              <div className="wp-loading">
                {searchScope === 'bucket' ? '当前分组没有匹配项' : '全部分组均未找到匹配项'}
                <div className="wp-empty-acts">
                  {searchScope === 'bucket' && (
                    <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => setSearchScope('all')}>
                      搜全部分组
                    </button>
                  )}
                  <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => select(null)}>
                    清除筛选
                  </button>
                </div>
              </div>
            ) : (prefs.detailed ? baseList.length === 0 : simpleItems.length === 0) ? (
              lens !== 'all' ? (
                <div className="wp-loading">
                  这个视角下暂时没有事项
                  <div className="wp-empty-acts">
                    <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny" onClick={() => onLensChange('all')}>
                      看全部待办
                    </button>
                  </div>
                </div>
              ) : (
                <EmptyState
                  bucket={state.bucket}
                  localOnly={props.localOnly}
                  view={state.view}
                  coverages={props.coverages}
                  onReadNow={props.onReadNow}
                  onOpenSettings={() => props.onOpenSettings('wechat')}
                />
              )
            ) : (
              <TodoList
                items={prefs.detailed ? baseList : simpleItems}
                searching={!!query}
                bucket={state.bucket}
                lens={lens}
                coverages={props.coverages}
                showBucketBadge={prefs.detailed && (Boolean(query && searchScope === 'all') || lens !== 'all')}
                onInspectGap={(cov) => setInspectingGap(cov)}
                onPin={props.onPinNote}
                onOpen={props.onOpenDetail}
                onComplete={props.onComplete}
                onPostpone={props.onPostpone}
                onConfirmDone={props.onComplete}
                onStillDoing={(id) => props.onReopen(id)}
                onTransferToFollowUp={props.onTransferToFollowUp}
                onDropTransfer={props.onDropTransfer}
                onRejectTransfer={props.onRejectTransfer}
                onIsMine={props.onIsMine}
                onNotMine={props.onNotMine}
                onBriefHoldClick={() => flashHint('现在是长按模式：按住圆圈片刻即完成；想点一下完成可在设置→外观里改', 2800)}
              />
            )}
            {!prefs.detailed && !query && lens === 'all' && simpleItems.length > 0 && (simpleRest > 0 || simpleExpanded) && (
              <div className="wp-simple-foot">
                {simpleRest > 0 ? (
                  <button type="button" className="wp-simple-more" onClick={() => setSimpleExpanded(true)}>
                    展开其余 {simpleRest} 条
                  </button>
                ) : (
                  <button type="button" className="wp-simple-more wp-simple-more--quiet" onClick={() => setSimpleExpanded(false)}>
                    收起，只看最要紧的 6 条
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {hint && !state.undo && !state.banner && (
        <div className="wp-skin-hint" role="status">
          {hint}
        </div>
      )}
      <UndoBar
        undo={state.undo}
        stackCount={props.undoStackCount}
        onUndo={props.onUndo}
        onDismiss={props.onDismissUndo}
      />
    </div>
  );
}

export function panelItemsCount(items: TodoItem[]): number {
  return items.length;
}
