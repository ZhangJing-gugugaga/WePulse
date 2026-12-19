import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { AlertTriangle, ArrowRight, MessageSquare, User, Database, Cpu, ShieldCheck } from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING } from '../theme';

export const SettingsPipelineScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const stages = [
    { icon: Database, title: 'WCDB 64 位解码', desc: 'keyset 分页 · zstd 2 MiB 上限' },
    { icon: MessageSquare, title: '混合消息归一化', desc: '文本/引用/文件/链接/撤回/合并' },
    { icon: Cpu, title: '动态分批并发分析', desc: '40 条 / 12k 字 · 并发 3 · 退避重试' },
    { icon: ShieldCheck, title: '单批隔离与落库', desc: 'analysis_batch 审计 · 子区间缺口' },
  ];

  const chipIdx = frame < 55 ? 0 : frame < 110 ? 1 : 2;

  return (
    <StudioStage chapter="设置与巨量混合消息管线" chapterIndex="05">
      <AbsoluteFill
        style={{
          padding: '124px 92px 68px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 32,
        }}
      >
        {/* Top clean Settings mockup */}
        <div
          style={{
            display: 'flex',
            borderRadius: 24,
            background: COLORS.darkGlass,
            border: `1px solid ${COLORS.darkBorder}`,
            boxShadow: '0 24px 64px rgba(0,0,0,0.45)',
            overflow: 'hidden',
            flex: 1.15,
          }}
        >
          {/* Sidebar */}
          <div
            style={{
              width: 260,
              padding: '26px 20px',
              background: 'rgba(9,16,14,0.72)',
              borderRight: `1px solid ${COLORS.darkBorder}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 11,
                border: `1px solid ${COLORS.emerald}`,
                color: COLORS.mint,
                fontSize: 16,
                fontWeight: 600,
                textAlign: 'center',
                marginBottom: 8,
              }}
            >
              打开待办清单
            </div>
            <div style={{ height: 1, background: 'rgba(255,255,255,0.08)', marginBottom: 4 }} />
            {['微信与读取', '密钥与用量', '身份与规则', '提醒', '桌面显示', '隐私与备份', '本地历史'].map(
              (nav, i) => (
                <div
                  key={nav}
                  style={{
                    position: 'relative',
                    padding: '10px 16px',
                    borderRadius: 10,
                    fontSize: 17,
                    fontWeight: i === 0 ? 700 : 500,
                    color: i === 0 ? COLORS.mint : COLORS.text2,
                    background: i === 0 ? 'rgba(46,169,142,0.16)' : 'transparent',
                  }}
                >
                  {i === 0 && (
                    <span
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: 8,
                        bottom: 8,
                        width: 4,
                        borderRadius: 4,
                        background: COLORS.emerald,
                      }}
                    />
                  )}
                  {nav}
                </div>
              ),
            )}
          </div>

          {/* Content */}
          <div
            style={{
              flex: 1,
              padding: '28px 36px',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            <div style={{ fontSize: 30, fontWeight: 700 }}>微信与读取 · 群聊与私聊统一选择</div>

            {/* Boxed Amber Warning Strip */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '13px 18px',
                borderRadius: 13,
                border: '1px solid rgba(245,184,75,0.45)',
                background: 'rgba(245,184,75,0.11)',
                fontSize: 17,
              }}
            >
              <AlertTriangle size={20} color={COLORS.amber} />
              <span style={{ flex: 1 }}>已启用本机只读授权 · 支持群聊与私聊分别筛选，不回显密钥。</span>
              <span
                style={{
                  padding: '5px 14px',
                  borderRadius: 9,
                  background: 'rgba(255,255,255,0.08)',
                  fontSize: 15,
                }}
              >
                核对授权
              </span>
            </div>

            {/* Filter chips */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {['全部 (517)', '群聊 (203)', '私聊 (314)'].map((lbl, idx) => (
                <div
                  key={lbl}
                  style={{
                    padding: '8px 20px',
                    borderRadius: 999,
                    fontSize: 17,
                    fontWeight: chipIdx === idx ? 700 : 500,
                    background:
                      chipIdx === idx ? COLORS.emerald : 'rgba(255,255,255,0.07)',
                    color: chipIdx === idx ? '#FFFFFF' : COLORS.text2,
                  }}
                >
                  {lbl}
                </div>
              ))}
              <div
                style={{
                  marginLeft: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: 17,
                  color: COLORS.text2,
                }}
              >
                <span>检查间隔</span>
                <span
                  style={{
                    padding: '6px 18px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.08)',
                    border: `1px solid ${COLORS.darkBorder}`,
                    fontWeight: 700,
                    color: COLORS.text1,
                  }}
                >
                  15
                </span>
                <span>分钟</span>
              </div>
            </div>

            {/* Sample conversation cards */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              {[
                { name: '示例项目推进群 A', kind: '群聊', count: '48 人', checked: true },
                { name: '示例产品协作群 B', kind: '群聊', count: '26 人', checked: true },
                { name: '示例技术交流群 C', kind: '群聊', count: '112 人', checked: false },
                { name: '示例客户支持群 D', kind: '群聊', count: '34 人', checked: false },
                { name: '示例私聊联系人 甲', kind: '私聊', count: '无需 @', checked: true },
                { name: '示例私聊联系人 乙', kind: '私聊', count: '直达指派', checked: false },
              ]
                .filter((c) => chipIdx === 0 || (chipIdx === 1 ? c.kind === '群聊' : c.kind === '私聊'))
                .map((c) => (
                  <div
                    key={c.name}
                    style={{
                      padding: '16px 18px',
                      borderRadius: 14,
                      background: c.checked ? 'rgba(46,169,142,0.1)' : 'rgba(255,255,255,0.04)',
                      border: `1px solid ${c.checked ? 'rgba(46,169,142,0.42)' : COLORS.darkBorder}`,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      fontSize: 17,
                    }}
                  >
                    <span
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        background: c.checked ? COLORS.emerald : 'transparent',
                        border: `1.5px solid ${c.checked ? COLORS.emerald : 'rgba(255,255,255,0.28)'}`,
                        flex: 'none',
                      }}
                    />
                    {c.kind === '私聊' ? (
                      <User size={18} color={COLORS.mint} />
                    ) : (
                      <MessageSquare size={18} color={COLORS.cyan} />
                    )}
                    <span style={{ fontWeight: 600, flex: 1 }}>{c.name}</span>
                    <span
                      style={{
                        padding: '2px 9px',
                        borderRadius: 6,
                        fontSize: 13,
                        background:
                          c.kind === '私聊'
                            ? 'rgba(46,169,142,0.2)'
                            : 'rgba(92,225,230,0.16)',
                        color: c.kind === '私聊' ? COLORS.mint : COLORS.cyan,
                      }}
                    >
                      {c.kind} · {c.count}
                    </span>
                  </div>
                ))}
            </div>
            <div style={{ fontSize: 15, color: COLORS.text3, marginTop: 'auto' }}>
              已选 3 个活跃会话（其余 511 个会话按需勾选，绝不自动全量读取）
            </div>
          </div>
        </div>

        {/* Bottom animated massive-message pipeline */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          {stages.map((st, idx) => {
            const Icon = st.icon;
            const local = spring({ frame: frame - 14 - idx * 10, fps, config: SMOOTH_SPRING });
            const activePulse = Math.floor(frame / 28) % stages.length === idx;
            return (
              <React.Fragment key={st.title}>
                <div
                  style={{
                    flex: 1,
                    padding: '22px 22px',
                    borderRadius: 18,
                    background: activePulse ? 'rgba(46,169,142,0.18)' : COLORS.darkGlass,
                    border: `1px solid ${activePulse ? COLORS.emerald : COLORS.darkBorder}`,
                    transform: `translateY(${interpolate(local, [0, 1], [18, 0])}px)`,
                    opacity: local,
                  }}
                >
                  <Icon size={24} color={COLORS.mint} />
                  <div style={{ fontSize: 19, fontWeight: 700, marginTop: 10 }}>{st.title}</div>
                  <div style={{ fontSize: 15, color: COLORS.text3, marginTop: 5 }}>{st.desc}</div>
                </div>
                {idx < stages.length - 1 && (
                  <ArrowRight size={24} color={COLORS.mint} style={{ opacity: 0.9, flex: 'none' }} />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
