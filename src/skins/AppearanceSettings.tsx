import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { colorModes, type ColorMode, defaults, editLook, getLook, linkWindows, names, optionalPages, pageKeys, skins, windows, type Look, type Skin, type Surface } from './model';
import { saveAppearance, useAppearance } from './appearance';
import { updateGlassRowRay, useGlassRim } from './glassOptics';
import { playPreviewRitual } from './ritualMotion';
import { SkinSelect } from '../components/SkinSelect';
import { USE_MOCK } from '../ipc/client';
import { applyMockWallpaper, getSavedWallpaperVariant, type WallpaperVariant } from './mockWallpaper';
import { useCompletion } from './useCompletion';

function LiveSampleRow({
  title,
  sub,
  due,
  priority,
  confirmButtons,
  rowRef,
  sampleRef,
}: {
  title: string;
  sub: string;
  due?: string;
  priority?: boolean;
  confirmButtons?: boolean;
  rowRef?: React.RefObject<HTMLDivElement | null>;
  sampleRef?: React.RefObject<HTMLSpanElement | null>;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const gesture = useCompletion(done, () => {
    setDone(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 900);
  });

  return (
    <div
      ref={rowRef}
      className={`wp-live-row ${priority ? 'wp-live-row--priority' : ''}`}
      data-done={done || undefined}
      data-completing={gesture.completing ? 'true' : undefined}
    >
      <button
        type="button"
        className={`wp-check ${done ? 'wp-check--on' : ''}`}
        aria-label={`试体验完成：${title}`}
        {...gesture.check}
        onClick={(e) => {
          e.stopPropagation();
          if (gesture.shouldIgnoreCheckClick(e)) return;
          if (done || gesture.method !== 'hold' || e.detail === 0) gesture.finish();
        }}
      >
        <span className="wp-check-box" aria-hidden="true">
          <Check aria-hidden="true" size={12} strokeWidth={3} />
        </span>
      </button>
      <div className="wp-live-row-main">
        <button
          type="button"
          ref={gesture.title}
          className="wp-row-title wp-live-row-title"
          {...gesture.swipe}
          onClick={() => {
            if (!gesture.suppress.current && gesture.method === 'click') gesture.finish();
            gesture.suppress.current = false;
          }}
        >
          <span ref={sampleRef}>{title}</span>
        </button>
        <small className="wp-live-row-sub">{sub}</small>
        {confirmButtons && !done && (
          <div className="wp-live-row-confirm">
            <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => gesture.finish()}>
              确认完成
            </button>
            <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny">
              还在做
            </button>
          </div>
        )}
      </div>
      {due && <span className="wp-live-row-due">{due}</span>}
    </div>
  );
}

function Choices({
  label,
  values,
  index,
  choose,
}: {
  label: string;
  values: readonly string[];
  index: number;
  choose: (i: number) => void;
}) {
  return (
    <div className="wp-choice" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        {values.map((v, i) => (
          <button key={v} type="button" aria-pressed={index === i} onClick={() => choose(i)}>
            {v}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AppearanceSettings({ reduce }: { reduce: boolean }) {
  const p = useAppearance();
  const { skin, linked } = p;
  const spec = skins[skin];
  const [target, setTarget] = useState<Surface>('panel');
  const [wallVariant, setWallVariant] = useState<WallpaperVariant>(() =>
    typeof window !== 'undefined' ? getSavedWallpaperVariant() : 'aurora',
  );
  const [failed, setFailed] = useState(false);
  const sampleRow = useRef<HTMLDivElement>(null);
  const sampleTitle = useRef<HTMLSpanElement>(null);
  const liveCardRef = useRef<HTMLDivElement>(null);
  const liveRimRef = useRef<HTMLCanvasElement>(null);
  const save = (next: typeof p) => setFailed(!saveAppearance(next));
  const o = getLook(p, target);
  useGlassRim(liveCardRef, liveRimRef, skin === 'glass', o.light);

  const previewMotion = (fallback: HTMLElement, currentSkin: Skin, look: Look) => {
    const el =
      currentSkin === 'glass'
        ? sampleRow.current ?? sampleTitle.current ?? fallback
        : sampleTitle.current ?? fallback;
    if (currentSkin === 'glass' && sampleRow.current) {
      sampleRow.current.animate([{ opacity: 0 }, { opacity: 0, offset: 0.76 }, { opacity: 1 }], { duration: 440 });
    }
    playPreviewRitual(el, currentSkin, look, p.method === 'swipe');
  };

  const list = linked || target === 'panel';
  const update = (patch: Partial<Look>) => {
    const next=editLook(p,target,patch);
    // 手选色组或调色时立即显示本次编辑，保留另一个色组以便随时切回。
    save(patch.tone!==undefined||patch.colors ? {...next,colorMode:'skin'} : next);
  };

  function range(
    key: 'density' | 'pen' | 'gap' | 'sun' | 'offset' | 'height' | 'light' | 'size' | 'hold',
    label: string,
    min: number,
    max: number,
    unit = ' px',
  ) {
    const value = key === 'size' ? p.size : key === 'hold' ? p.hold : o[key];
    return (
      <label className="wp-material-range" data-setting={key}>
        <span>{label}</span>
        <output>
          {key === 'size' ? spec.base + value : value}
          {unit}
        </output>
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={key === 'hold' ? 50 : 1}
          style={{ '--range-pct': `${(((value - min) / (max - min)) * 100).toFixed(2)}%` } as React.CSSProperties}
          value={value}
          onChange={(e) => {
            const n = e.currentTarget.valueAsNumber;
            if (key === 'size' || key === 'hold') save({ ...p, [key]: n });
            else update({ [key]: n });
          }}
        />
      </label>
    );
  }

  function pigment(key: 'ribbon' | 'label' | 'red' | 'base' | 'accent', label: string) {
    const pair = o.colors[o.tone]!;
    const value = key === 'accent' || key === 'base' ? pair[key] : o[key];
    return (
      <label className="wp-pigment" data-setting={key}>
        {label}
        <input
          type="color"
          value={value}
          onChange={(e) => {
            const color = e.currentTarget.value;
            if (key === 'accent' || key === 'base') {
              update({ colors: o.colors.map((v, i) => (i === o.tone ? { ...v, [key]: color } : v)) });
            } else {
              update({ [key]: color });
            }
          }}
        />
      </label>
    );
  }

  return (
    <section className="wp-appearance" aria-label="皮肤与交互">
      <div className="wp-skins" role="group" aria-label="皮肤">
        {names.map((id) => (
          <button
            type="button"
            key={id}
            data-swatch={id}
            aria-pressed={id === skin}
            onClick={() => save({ ...p, skin: id })}
          >
            <i aria-hidden="true" />
            <span>{skins[id].name}</span>
          </button>
        ))}
      </div>
      {failed && <p role="alert">外观未保存，请检查本机存储空间。</p>}

      {/* 实时试排：始终按 380px 桌面小浮窗比例展示，一眼看到真实手感和材质 */}
      <div className="wp-live-stage" aria-label="实时外观与手感试体验">
        <div className="wp-live-stage-toolbar">
          <span>
            上手试一试 · {spec.name}（{p.method === 'hold' ? `按住圆圈 ${(p.hold / 1000).toFixed(1)} 秒` : p.method === 'swipe' ? '在标题上横划' : '单击圆圈'}试试完成手感）
          </span>
        </div>
        <div
          ref={liveCardRef}
          className="wp-live-card wp-live-card--compact"
          onPointerMove={(e) => {
            if (skin === 'glass' && e.pointerType !== 'touch') updateGlassRowRay(e.target, e.clientX);
          }}
        >
          {skin === 'glass' && <canvas ref={liveRimRef} className="wp-rim-canvas" aria-hidden="true" />}
          <div className="wp-live-rows">
            <LiveSampleRow
              title="把上周会议提到的三条需求整理成需求清单，并同步给设计同学确认排期"
              sub="开发群 · 阿远负责"
              due="逾期 3 小时"
              priority
              rowRef={sampleRow}
              sampleRef={sampleTitle}
            />
            <LiveSampleRow
              title="发新版报价（客户版）"
              sub="项目推进群 · 阿远负责 · 有人说已发，客户版待核实"
              due="18:00"
              confirmButtons
            />
          </div>
        </div>
      </div>

      <div className="wp-appearance-link">
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={linked}
            onChange={(e) => {
              save(linkWindows(p, e.target.checked));
              setTarget('panel');
            }}
          />
          主窗口、清单、灵动岛、便签和设置页统一用这套风格
        </label>
        {!linked && (
          <SkinSelect
            className="wp-input"
            aria-label="调整窗口"
            value={target}
            onChange={(v) => setTarget(v as Surface)}
            options={Object.entries(windows).map(([id, name]) => ({ value: id, label: name }))}
          />
        )}
      </div>

      <div className="wp-material-controls">
        <div>
          <Choices label="明暗模式" values={Object.values(colorModes)} index={Object.keys(colorModes).indexOf(p.colorMode)}
            choose={(i)=>save({...p,colorMode:Object.keys(colorModes)[i] as ColorMode})}/>
          <Choices label={spec.surface} values={spec.styles} index={o.style} choose={(style) => update({ style })} />
          {(linked || target !== 'settings' || skin !== 'glass') &&
            range('density', spec.density, 0, 100, '%')}
          {skin === 'glass' && (
            <>
              {range('light', '边缘光泽强度', 0, 100, '%')}
              {(linked || target !== 'settings') && (
                <label className="wp-switch">
                  <input
                    type="checkbox"
                    checked={o.lens !== false}
                    disabled={o.style === 1}
                    onChange={(e) => update({ lens: e.target.checked })}
                  />
                  边缘折射（玻璃厚边弯折背景）
                </label>
              )}
              {(linked || target !== 'settings') && (
                <label className="wp-switch">
                  <input
                    type="checkbox"
                    checked={o.guard}
                    onChange={(e) => update({ guard: e.target.checked })}
                  />
                  随背景自动调浓淡，保证文字清晰
                </label>
              )}
              <p className="wp-glass-tip">
                {o.style === 1
                  ? '「柔雾磨砂」靠柔化背景出质感，不开边缘折射。想看边缘把背景折弯的效果，切到「清透水玻」或「厚切棱镜」。'
                  : '好玻璃像一片薄透镜：中间清澈、只有厚边把背后的字和光弯折一下，外沿一圈极细的折光亮边。浓淡往左拉更清澈如水，文字清晰度始终有底线保护。'}
              </p>
              {USE_MOCK && (
                <div className="wp-wallpaper-preview">
                  <Choices
                    label="预览桌面背景（仅预览生效）"
                    values={['极光桌面', '白昼浅底', '墨夜工作台']}
                    index={wallVariant === 'daylight' ? 1 : wallVariant === 'night' ? 2 : 0}
                    choose={(i) => {
                      const v: WallpaperVariant = i === 1 ? 'daylight' : i === 2 ? 'night' : 'aurora';
                      setWallVariant(v);
                      applyMockWallpaper(v);
                    }}
                  />
                </div>
              )}
            </>
          )}
          {skin === 'paper' && (
            <>
              {pigment('ribbon', '书签丝带颜色')}
              {list && range('pen', '划线笔锋粗细', 1, 8)}
              <label className="wp-switch">
                <input
                  type="checkbox"
                  checked={o.guard}
                  onChange={(e) => update({ guard: e.target.checked })}
                />
                说明文字用手写体
              </label>
            </>
          )}
          {skin === 'board' && (
            <>
              {list && range('gap', '牌片轴点间距', 1, 9)}
              {range('light', '机壳反光强度', 0, 100, '%')}
            </>
          )}
          {skin === 'vinyl' && (
            <>
              {pigment('label', '唱标圆标颜色')}
              {range('density', '唱片纹浓度', 0, 100, '%')}
            </>
          )}
          {skin === 'ink' && (
            <>
              {range('sun', '落日水平位置', 7, 93, '%')}
              <Choices
                label="题字方向"
                values={['横排（清爽）', '自动竖排']}
                index={o.horizontal ? 0 : 1}
                choose={(i) => update({ horizontal: i === 0 })}
              />
            </>
          )}
          {skin === 'print' && (
            <>
              {pigment('red', '套印副色（错版色）')}
              {range('offset', '错位套印像素', 1, 10)}
            </>
          )}
        </div>
        <div>
          {p.colorMode!=='skin'&&<small>手选配色或调色会切回「沿用皮肤」。</small>}
          <Choices label="配色" values={spec.tones} index={o.tone} choose={(tone) => update({ tone })} />
          <div className="wp-pigments">
            {pigment('base', '底色')}
            {pigment('accent', '强调色')}
          </div>
          {list && (
            <>
              <Choices
                label={spec.motion}
                values={spec.steps}
                index={o.motion}
                choose={(motion) => update({ motion })}
              />
              <button
                type="button"
                className="wp-motion-preview"
                disabled={reduce}
                onClick={(e) => previewMotion(e.currentTarget, skin, o)}
              >
                {reduce ? '已开启减少动效' : '在样片上预览完成动效'}
              </button>
            </>
          )}
          <label className="wp-switch" style={{ marginTop: 10 }}>
            <input
              type="checkbox"
              checked={o.ornament !== false}
              onChange={(e) => update({ ornament: e.target.checked })}
            />
            {{
              glass: '保留弹出时一缕细光掠过玻璃边缘',
              paper: '保留铅笔屑与小胶带',
              board: '保留四角螺丝与牌轴金属细节',
              vinyl: '保留唱片露出与封套书脊细节',
              ink: '保留木轴杆与朱砂印章点缀',
              print: '保留网点纹理与套印十字标记细节',
            }[skin]}
          </label>
          <button type="button" className="wp-reset-look" onClick={() => update(defaults(skin))}>
            恢复{spec.name}默认样子
          </button>
        </div>
      </div>

      <h3>清单怎么看、怎么完成</h3>
      <div className="wp-material-controls">
        <div>
          <Choices
            label="默认视图"
            values={['极简', '全部']}
            index={+p.detailed}
            choose={(i) => save({ ...p, detailed: !!i })}
          />
          {range('size', '正文字号', -1, 6)}
          {list && range('height', '全部视图行高', 36, 96)}
        </div>
        <div>
          <Choices
            label="完成方式"
            values={['点一下圆圈', '长按圆圈', '横划标题']}
            index={p.method === 'click' ? 0 : p.method === 'hold' ? 1 : 2}
            choose={(i) => save({ ...p, method: i === 0 ? 'click' : i === 1 ? 'hold' : 'swipe' })}
          />
          {p.method === 'hold' && range('hold', '长按多久算完成', 300, 1200, ' 毫秒')}
          <label className="wp-switch">
            <input
              type="checkbox"
              checked={p.showScrollbar}
              onChange={(e) => save({ ...p, showScrollbar: e.target.checked })}
            />
            在清单边缘显示滚动条（默认隐藏，滚轮照样滑）
          </label>
          <p>
            {p.method === 'swipe'
              ? '在行标题上横划一下即完成，点标题看详情。'
              : p.method === 'hold'
                ? '按住圆圈慢慢卷起/蓄力，到点飞走；中途松手会摊开复原，防止误完成。'
                : '点一下圆圈立刻完成，点行标题看详情。'}
            撤销按 Ctrl + Z。
          </p>
        </div>
      </div>
      <h3>主窗口与聊天</h3>
      <Choices label="引用消息样式" values={['引用在上','引用在下']} index={p.quoteAbove?0:1}
        choose={i=>save({...p,quoteAbove:i===0})}/>
      <div className="wp-choice">
        <span>侧栏入口</span>
        <button type="button" className="wp-reset-look" disabled={!p.hiddenPages.length}
          onClick={()=>save({...p,hiddenPages:[]})}>恢复全部入口</button>
      </div>
      <p>待办清单、聊天记录和设置始终显示。隐藏入口后，仍可以通过快捷键或相关页面打开。</p>
      <div className="wp-sidebar-options" role="group" aria-label="侧栏入口">
        {pageKeys.map(key=><label className="wp-switch" key={key}>
          <input type="checkbox" checked={!p.hiddenPages.includes(key)} onChange={e=>save({...p,hiddenPages:e.target.checked?
            p.hiddenPages.filter(k=>k!==key):[...p.hiddenPages,key]})}/>
          {optionalPages[key]}
        </label>)}
      </div>
    </section>
  );
}
