/**
 * 桌面常驻浮层预览（PRD 2.6 轻层）。
 *
 * 真实运行时这一层是独立的 Tauri 窗口；看板里给的是同构预览：
 *   - 形态：灵动岛 / 桌宠 / 仅托盘（对应 Settings.dock_mode）
 *   - 四态：idle / thinking / alert / sleeping（对应 TrayState）
 *   - 收缩胶囊：滚轮翻看待办，不展开也能预览
 *   - 单条 Pin：把一条待办钉成桌面便签，双击关闭
 *
 * 所有状态变化都走真实的 api.wp_update_settings / wp_add_todo，
 * 不是纯前端假动作。
 *
 * 返回 { el, update }：外部数据变了就 update()，不要重建 —— 重建会丢掉
 * 展开态、滚轮位置和已钉的便签。
 */

import { h, icon, clear } from '../lib/dom.js';

export const TRAY_STATES = [
  { key: 'idle', label: '静默待机', lamp: 'idle', desc: '绿 · 正常巡检中，无事不打扰' },
  { key: 'thinking', label: '正在补扫', lamp: 'thinking', desc: '黄 · 开机补扫或手动回溯中' },
  { key: 'alert', label: '有新待办', lamp: 'alert', desc: '红 · 有新待办或底层异常' },
  { key: 'sleeping', label: '免打扰', lamp: 'sleeping', desc: '灰 · 下班时段，不弹窗不推送' },
];

const DOCK_MODES = [
  { key: 'island', label: '灵动岛' },
  { key: 'pet', label: '桌宠' },
  { key: 'tray_only', label: '仅托盘' },
];

function petSvg() {
  // 一个「值班灯」小方块：天线上的灯就是托盘灯，四态只改灯色与眼睛
  return h(
    'svg',
    { class: 'pet__svg', viewBox: '0 0 72 72', role: 'img', 'aria-label': '桌宠' },
    h('line', { x1: 36, y1: 17, x2: 36, y2: 26, stroke: 'currentColor', 'stroke-width': 2 }),
    h('circle', { class: 'pet__lamp', cx: 36, cy: 12, r: 6 }),
    h('rect', { class: 'pet__body', x: 12, y: 26, width: 48, height: 36, rx: 14 }),
    h('circle', { class: 'pet__eye', cx: 28, cy: 44, r: 4 }),
    h('circle', { class: 'pet__eye', cx: 44, cy: 44, r: 4 }),
    h('rect', { class: 'pet__body', x: 22, y: 62, width: 8, height: 5, rx: 2 }),
    h('rect', { class: 'pet__body', x: 42, y: 62, width: 8, height: 5, rx: 2 }),
  );
}

export function createOverlay(initial) {
  let props = { ...initial };
  const state = {
    preview: props.tray || 'idle',
    collapsed: true,
    wheelIndex: 0,
    pinnedId: null,
    busy: false,
  };

  const root = h('div', { class: 'stage' });

  function activeList() {
    const open = props.todos.filter((t) => t.status === '待我处理' || t.status === '需跟进');
    return open.length ? open : props.todos;
  }

  function currentPreview() {
    const list = activeList();
    if (!list.length) return '暂无待办';
    const i = ((state.wheelIndex % list.length) + list.length) % list.length;
    return list[i].title;
  }

  function renderBar() {
    return h(
      'div',
      { class: 'stage__bar' },
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'stat__label' }, '常驻形态'),
        h(
          'div',
          { class: 'segmented', role: 'group', 'aria-label': '常驻形态' },
          DOCK_MODES.map((m) =>
            h(
              'button',
              {
                type: 'button',
                class: 'segmented__btn',
                'aria-pressed': String(props.settings.dock_mode === m.key),
                disabled: state.busy,
                onClick: async () => {
                  if (props.settings.dock_mode === m.key) return;
                  state.busy = true;
                  render();
                  try {
                    await props.onDockMode(m.key);
                  } finally {
                    state.busy = false;
                    render();
                  }
                },
              },
              m.label,
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'stat__label' }, '状态预览'),
        h(
          'div',
          { class: 'segmented', role: 'group', 'aria-label': '状态预览' },
          TRAY_STATES.map((s) =>
            h(
              'button',
              {
                type: 'button',
                class: 'segmented__btn',
                'aria-pressed': String(state.preview === s.key),
                onClick: () => {
                  state.preview = s.key;
                  render();
                },
              },
              s.label,
            ),
          ),
        ),
      ),
    );
  }

  function renderIsland() {
    const trayInfo = TRAY_STATES.find((s) => s.key === state.preview) || TRAY_STATES[0];
    const list = activeList();
    const activeIdx = list.length ? state.wheelIndex % list.length : -1;

    const pill = h(
      'button',
      {
        type: 'button',
        class: 'island__pill',
        'aria-expanded': String(!state.collapsed),
        onClick: () => {
          state.collapsed = !state.collapsed;
          render();
        },
      },
      h('span', { class: `lamp lamp--${trayInfo.lamp}`, 'aria-hidden': 'true' }),
      h('span', { class: 'island__preview' }, currentPreview()),
      h('span', { class: 'island__hint' }, state.collapsed ? '滚轮翻看' : '收起'),
    );

    const body = state.collapsed
      ? null
      : h(
          'div',
          { class: 'island__list' },
          list.length
            ? list.map((t, i) =>
                h(
                  'div',
                  { class: `island__row ${i === activeIdx ? 'island__row--active' : ''}` },
                  h('span', { class: `prio prio--${t.priority}`, 'aria-hidden': 'true' }),
                  h('span', { class: 'island__row-text' }, t.title),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'iconbtn',
                      'aria-label': `把「${t.title}」钉到桌面`,
                      onClick: (e) => {
                        e.stopPropagation();
                        state.pinnedId = t.id;
                        render();
                      },
                    },
                    icon('Pin', { size: 14 }),
                  ),
                ),
              )
            : h('p', { class: 'muted', style: { padding: '8px' } }, '这一小时没有需要跟进的任务'),
          h(
            'form',
            {
              class: 'island__add',
              onSubmit: async (e) => {
                e.preventDefault();
                const input = e.currentTarget.querySelector('input');
                const text = input.value.trim();
                if (!text) return;
                input.value = '';
                await props.onAddTodo(text);
              },
            },
            h('input', {
              class: 'input',
              type: 'text',
              placeholder: '回车新增一条待办',
              'aria-label': '新增待办',
            }),
            h('button', { type: 'submit', class: 'btn btn--sm' }, icon('Plus', { size: 14 }), '添加'),
          ),
        );

    return h(
      'div',
      {
        class: `island ${state.collapsed ? 'island--collapsed' : ''}`,
        onWheel: (e) => {
          // 收缩态滚轮翻看：无需展开大列表
          const l = activeList();
          if (!l.length) return;
          e.preventDefault();
          const dir = e.deltaY > 0 ? 1 : -1;
          state.wheelIndex = (state.wheelIndex + dir + l.length) % l.length;
          render();
        },
      },
      pill,
      body,
    );
  }

  function renderPet() {
    const trayInfo = TRAY_STATES.find((s) => s.key === state.preview) || TRAY_STATES[0];
    const list = activeList();
    const current = list.length ? list[state.wheelIndex % list.length] : null;

    return h(
      'button',
      {
        type: 'button',
        class: `pet pet--${state.preview}`,
        'aria-label': `桌宠，当前状态：${trayInfo.label}。单击切换下一条待办`,
        onClick: () => {
          if (!list.length) return;
          state.wheelIndex = (state.wheelIndex + 1) % list.length;
          render();
        },
      },
      h('span', { class: 'pet__bubble' }, current ? current.title : '暂无待办'),
      petSvg(),
      h('span', { class: 'pet__caption' }, `${trayInfo.label} · 单击切换下一条`),
    );
  }

  function renderPin() {
    const t = props.todos.find((x) => x.id === state.pinnedId);
    if (!t) return null;
    return h(
      'div',
      {
        class: 'pinnote',
        role: 'button',
        tabindex: '0',
        'aria-label': `桌面便签：${t.title}。双击或回车关闭`,
        onDblclick: () => {
          state.pinnedId = null;
          render();
        },
        onKeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            state.pinnedId = null;
            render();
          }
        },
      },
      h(
        'div',
        { class: 'pinnote__head' },
        h('span', { class: 'row' }, icon('Pin', { size: 12 }), '已钉在桌面'),
        h('span', {}, '双击关闭'),
      ),
      h('p', { class: 'pinnote__text' }, t.title),
      h('p', { class: 'pinnote__hint' }, `${t.source_group} · ${t.source_sender}`),
    );
  }

  function renderField() {
    const mode = props.settings.dock_mode;
    return h(
      'div',
      { class: 'stage__field', style: { opacity: String(Math.max(20, props.settings.opacity) / 100) } },
      h('span', { class: 'stage__caption' }, '桌面示意 · 浮层常驻位置'),
      mode === 'tray_only'
        ? h(
            'div',
            { class: 'state', style: { padding: '48px 16px' } },
            icon('Moon', { size: 20, className: 'state__icon' }),
            h('p', { class: 'state__title' }, '常驻形态已关闭'),
            h('p', { class: 'state__hint' }, '当前只在系统托盘运行，看板仍可随时打开'),
          )
        : mode === 'pet'
          ? renderPet()
          : renderIsland(),
      renderPin(),
      h(
        'div',
        { class: 'stage__taskbar', 'aria-hidden': 'true' },
        h('span', { class: 'stage__taskbar-dot' }),
        h('span', { class: 'stage__taskbar-dot' }),
        h('span', { class: 'stage__taskbar-dot' }),
      ),
    );
  }

  function render() {
    clear(root);
    root.appendChild(renderBar());
    root.appendChild(renderField());
    root.appendChild(
      h(
        'div',
        { class: 'row row--between' },
        h(
          'div',
          { class: 'row' },
          h('label', { class: 'stat__label', for: 'overlay-opacity' }, '悬浮窗透明度'),
          h('input', {
            class: 'range',
            id: 'overlay-opacity',
            type: 'range',
            min: '20',
            max: '100',
            step: '5',
            value: String(props.settings.opacity),
            style: { width: '160px' },
            onChange: (e) => props.onOpacity(Number(e.target.value)),
          }),
          h('span', { class: 'stat__value num' }, `${props.settings.opacity}%`),
        ),
        h(
          'p',
          { class: 'stat__label' },
          props.settings.screen_shield ? '录屏与投屏隐身：已开启' : '录屏与投屏隐身：已关闭',
        ),
      ),
    );
  }

  render();

  return {
    el: root,
    /** 外部数据变了就调这个，不要重建组件 */
    update(next) {
      props = { ...props, ...next };
      render();
    },
  };
}
