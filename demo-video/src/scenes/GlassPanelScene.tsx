import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {
  Plus,
  Search,
  Newspaper,
  RefreshCw,
  Settings2,
  X,
  Check,
  Undo2,
  Sun,
  Moon,
} from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING, SNAPPY_SPRING } from '../theme';

const SAMPLE_TASKS = [
  { id: '1', title: '确认新版需求排期与上线节点', meta: '项目推进群', due: '逾期 2h', danger: true },
  { id: '2', title: '回复设计稿评审意见', meta: '私聊 · 同事 A', due: '今天 16:00', priv: true },
  { id: '3', title: '整理本周客户反馈摘要', meta: '产品协作群', due: '今天 18:00' },
  { id: '4', title: '核对下周迭代测试清单', meta: '研发交流群', due: '明天 10:00' },
];

export const GlassPanelScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Timeline (420f = 14s):
  // 0-120: Dark Pine-Obsidian glass opens beside top island
  // 120-235: Click '+' -> slide-down Quick Add types & saves new task!
  // 235-315: Complete row #2 -> animated checkmark pop + Undo bar
  // 315-420: Smoothly transition into Light Warm-Crystal glass!
  const panelIn = spring({ frame: frame - 8, fps, config: SMOOTH_SPRING });
  const lightMix = interpolate(frame, [300, 345], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const isLight = lightMix > 0.5;

  const quickAddOpen = frame >= 105 && frame < 215;
  const quickAddH = spring({
    frame: quickAddOpen ? frame - 105 : 215 - frame,
    fps,
    config: SNAPPY_SPRING,
  });
  const typedText = '提交周五汇报 PPT 终稿';
  const charCount = Math.floor(
    interpolate(frame, [120, 185], [0, typedText.length], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    }),
  );
  const newTaskSaved = frame >= 205;
  const completedIdx = frame >= 248 ? 1 : -1;
  const undoIn = spring({ frame: frame - 252, fps, config: SNAPPY_SPRING });

  const tabActive =
    frame < 100 ? 0 : frame < 280 ? 0 : frame < 330 ? 1 : frame < 375 ? 2 : 0;

  const glassBg = isLight
    ? 'rgba(246, 250, 249, 0.64)'
    : 'rgba(14, 24, 22, 0.62)';
  const glassBorder = isLight ? COLORS.lightBorder : COLORS.darkBorder;
  const fg1 = isLight ? COLORS.lightText1 : COLORS.text1;
  const fg2 = isLight ? 'rgba(16, 36, 33, 0.84)' : COLORS.text2;
  const fg3 = isLight ? 'rgba(16, 36, 33, 0.66)' : COLORS.text3;

  return (
    <StudioStage
      chapter="透明毛玻璃清单 · 极简交互与双主题"
      chapterIndex="03"
      lightAura={lightMix}
    >
      <AbsoluteFill
        style={{
          padding: '122px 92px 64px',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 64,
        }}
      >
        {/* Left feature callouts */}
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 24,
            color: fg1,
          }}
        >
          <div style={{ fontSize: 50, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.18 }}>
            主角只有待办本身
          </div>
          <div style={{ fontSize: 23, color: fg2, lineHeight: 1.65 }}>
            移除厚重白底与常驻聊天式输入框，全面升级 Win10/11 原生 Acrylic 毛玻璃与微动效。
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 8 }}>
            {[
              { active: quickAddOpen, label: '顶栏 + 号（Ctrl+N）按需滑出新增，保存即收起' },
              { active: !quickAddOpen && completedIdx >= 0 && !isLight, label: '圆形勾选即时消项，底部轻提示支持一键撤销' },
              { active: isLight, label: 'Pine-Obsidian 暗色 / Warm-Crystal 浅色通透双主题' },
              { active: !quickAddOpen && completedIdx < 0 && !isLight, label: '顶栏纯图标工具栏，任务首行顶对齐与悬停操作' },
            ].map((item) => (
              <div
                key={item.label}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  fontSize: 20,
                  padding: '12px 18px',
                  borderRadius: 14,
                  background: item.active
                    ? isLight
                      ? 'rgba(23,123,101,0.12)'
                      : 'rgba(46,169,142,0.16)'
                    : 'transparent',
                  border: `1px solid ${item.active ? COLORS.emerald : 'transparent'}`,
                  color: fg1,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: item.active ? COLORS.emerald : fg3,
                    flex: 'none',
                  }}
                />
                {item.label}
              </div>
            ))}
          </div>

          {/* Theme toggle indicator */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              marginTop: 8,
              padding: '8px 16px',
              borderRadius: 999,
              width: 'fit-content',
              background: glassBg,
              border: `1px solid ${glassBorder}`,
              fontSize: 17,
              color: fg2,
            }}
          >
            {isLight ? <Sun size={18} color="#B45309" /> : <Moon size={18} color={COLORS.mint} />}
            {isLight ? '浅色 · Warm-Crystal Glass' : '暗色 · Pine-Obsidian Glass'}
          </div>
        </div>

        {/* Right: Coexisting Island + Glass Todo Panel */}
        <div
          style={{
            position: 'relative',
            width: 560,
            height: 760,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 20,
          }}
        >
          {/* Top coexisting Dynamic Island */}
          <div
            style={{
              padding: '12px 28px',
              borderRadius: 999,
              background: 'linear-gradient(160deg, rgba(28,54,49,0.92), rgba(8,27,25,0.95))',
              border: '1px solid rgba(255,255,255,0.2)',
              boxShadow: '0 14px 36px rgba(0,0,0,0.42)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 18,
              color: '#F4FCF9',
              fontWeight: 500,
              opacity: panelIn,
            }}
          >
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: COLORS.mint,
                boxShadow: `0 0 10px ${COLORS.mint}`,
              }}
            />
            {newTaskSaved ? (completedIdx >= 0 ? '4 条待办' : '5 条待办') : '4 条待办'}
          </div>

          {/* Main Frosted Glass Todo Panel */}
          <div
            style={{
              width: 520,
              flex: 1,
              borderRadius: 26,
              background: glassBg,
              backdropFilter: 'blur(28px) saturate(160%)',
              border: `1px solid ${glassBorder}`,
              boxShadow: isLight
                ? '0 28px 70px rgba(12,34,29,0.18), inset 0 1px 0 rgba(255,255,255,0.85)'
                : '0 28px 70px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.22)',
              padding: '20px 22px',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              transform: `scale(${interpolate(panelIn, [0, 1], [0.94, 1])}) translateY(${interpolate(panelIn, [0, 1], [24, 0])}px)`,
              opacity: panelIn,
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            {/* Header (~44px icon-only toolbar) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: isLight ? '#177B65' : COLORS.mint,
                  boxShadow: isLight ? '0 0 0 3px rgba(23,123,101,0.16)' : `0 0 12px ${COLORS.mint}`,
                }}
              />
              <span style={{ fontSize: 21, fontWeight: 700, color: fg1 }}>待办</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, color: fg2 }}>
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: quickAddOpen
                      ? COLORS.emerald
                      : isLight
                        ? 'rgba(23,123,101,0.12)'
                        : 'rgba(46,169,142,0.18)',
                    color: quickAddOpen ? '#FFFFFF' : isLight ? '#177B65' : COLORS.mint,
                  }}
                >
                  <Plus size={20} />
                </div>
                {[Search, Newspaper, RefreshCw, Settings2, X].map((Icon, i) => (
                  <div
                    key={i}
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Icon size={18} />
                  </div>
                ))}
              </div>
            </div>

            {/* Slim Pill Tabs */}
            <div
              style={{
                display: 'flex',
                gap: 4,
                padding: 4,
                borderRadius: 999,
                background: isLight ? 'rgba(16,36,33,0.06)' : 'rgba(255,255,255,0.06)',
              }}
            >
              {[
                { label: '待我', count: newTaskSaved ? (completedIdx >= 0 ? 4 : 5) : 4 },
                { label: '跟进', count: 1 },
                { label: '确认', count: 1 },
                { label: '较早', count: 0 },
                { label: '完成', count: completedIdx >= 0 ? 2 : 1 },
              ].map((t, idx) => (
                <div
                  key={t.label}
                  style={{
                    flex: 1,
                    textAlign: 'center',
                    padding: '6px 0',
                    borderRadius: 999,
                    fontSize: 15,
                    fontWeight: tabActive === idx ? 700 : 500,
                    background:
                      tabActive === idx
                        ? isLight
                          ? 'rgba(23,123,101,0.18)'
                          : 'rgba(46,169,142,0.28)'
                        : 'transparent',
                    color:
                      tabActive === idx
                        ? isLight
                          ? '#0F5D4C'
                          : COLORS.mint
                        : fg2,
                  }}
                >
                  {t.label} {t.count > 0 ? t.count : ''}
                </div>
              ))}
            </div>

            {/* On-demand '+' Quick Add slide-down */}
            {quickAddH > 0.02 && (
              <div
                style={{
                  maxHeight: quickAddH * 64,
                  opacity: quickAddH,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 14px',
                    borderRadius: 14,
                    background: isLight ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.08)',
                    border: `1px solid ${COLORS.emerald}`,
                    fontSize: 17,
                    color: fg1,
                  }}
                >
                  <span style={{ flex: 1 }}>
                    {typedText.slice(0, charCount)}
                    <span style={{ color: COLORS.emerald }}>|</span>
                  </span>
                  <span
                    style={{
                      padding: '4px 12px',
                      borderRadius: 8,
                      background: COLORS.emerald,
                      color: '#fff',
                      fontSize: 14,
                      fontWeight: 600,
                    }}
                  >
                    添加
                  </span>
                </div>
              </div>
            )}

            {/* Task rows */}
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, marginTop: 4 }}>
              {[
                ...(newTaskSaved
                  ? [{ id: 'new', title: typedText, meta: '手动添加', due: '今天' }]
                  : []),
                ...SAMPLE_TASKS,
              ].map((task, idx) => {
                const isDone =
                  task.id === '2' && completedIdx >= 0;
                const rowAlpha = isDone
                  ? interpolate(frame, [248, 266], [1, 0.56], {
                      extrapolateRight: 'clamp',
                    })
                  : 1;
                return (
                  <div
                    key={task.id}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 14,
                      padding: '16px 8px',
                      borderBottom: `1px solid ${isLight ? 'rgba(16,36,33,0.08)' : 'rgba(255,255,255,0.08)'}`,
                      opacity: rowAlpha,
                    }}
                  >
                    <div
                      style={{
                        width: 24,
                        height: 24,
                        marginTop: 2,
                        borderRadius: '50%',
                        border: `2px solid ${isDone ? COLORS.emerald : isLight ? 'rgba(23,123,101,0.55)' : 'rgba(112,239,199,0.55)'}`,
                        background: isDone ? COLORS.emerald : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flex: 'none',
                      }}
                    >
                      {isDone && <Check size={14} color="#fff" strokeWidth={3} />}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 18,
                          fontWeight: 600,
                          color: fg1,
                          textDecoration: isDone ? 'line-through' : 'none',
                          lineHeight: 1.38,
                        }}
                      >
                        {task.title}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          marginTop: 5,
                          fontSize: 14,
                          color: fg3,
                        }}
                      >
                        {'priv' in task && task.priv && (
                          <span
                            style={{
                              padding: '1px 7px',
                              borderRadius: 6,
                              background: isLight
                                ? 'rgba(23,123,101,0.14)'
                                : 'rgba(46,169,142,0.2)',
                              color: isLight ? '#0F5D4C' : COLORS.mint,
                              fontSize: 12,
                              fontWeight: 600,
                            }}
                          >
                            私
                          </span>
                        )}
                        <span>{task.meta}</span>
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: 'danger' in task && task.danger
                          ? isLight
                            ? '#C03A35'
                            : COLORS.coral
                          : fg2,
                        whiteSpace: 'nowrap',
                        marginTop: 3,
                      }}
                    >
                      {task.due}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Undo pill */}
            {completedIdx >= 0 && (
              <div
                style={{
                  position: 'absolute',
                  left: 22,
                  right: 22,
                  bottom: 18,
                  padding: '11px 18px',
                  borderRadius: 14,
                  background: isLight ? '#102421' : '#1E332E',
                  color: '#F1F7F5',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 16,
                  opacity: undoIn,
                  transform: `translateY(${interpolate(undoIn, [0, 1], [18, 0])}px)`,
                  boxShadow: '0 10px 26px rgba(0,0,0,0.3)',
                }}
              >
                <span>已完成 1 条待办</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    color: COLORS.mint,
                    fontWeight: 600,
                  }}
                >
                  <Undo2 size={16} /> 撤销
                </span>
              </div>
            )}
          </div>
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
