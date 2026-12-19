import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Newspaper, Plus, RefreshCw, ExternalLink, Pin, Check } from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING } from '../theme';

const ARTICLES = [
  {
    status: '已摘要',
    tone: COLORS.mint,
    bg: 'rgba(46,169,142,0.18)',
    title: '行业周报：AI 桌面 Agent 的本地隐私架构演进',
    official: '某技术观察号 · 2 小时前',
    tldr: '总结了本地只读提取、DPAPI 凭据隔离与轻量化摘要管线的三大落地实践。',
    points: [
      '采用零额外浏览器内核的纯 HTTP + HTML 解析，体积下降 98%',
      '通过严格 SSRF 白名单与合法参数校验，避免无效请求',
      '当遇到验证页时自动降级为分享卡片摘要并诚实标注来源',
    ],
  },
  {
    status: '仅卡片',
    tone: COLORS.slate,
    bg: 'rgba(148,163,184,0.18)',
    title: '团队协作流程复盘：如何减少跨群遗漏',
    official: '某管理专栏 · 昨天',
    tldr: '基于转发卡片标题与摘要提取关键线索，可随时点击「重新抓取」。',
    points: [],
  },
  {
    status: '需验证',
    tone: COLORS.amber,
    bg: 'rgba(245,184,75,0.18)',
    title: '外部研报分享：2026 Q4 产品趋势速览',
    official: '某行业研究号 · 昨天',
    tldr: '原文触发访问验证（绝不绕过验证码），请点击「打开原文」在浏览器查看。',
    points: [],
  },
];

export const ArticlesAndNoteScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const noteIn = spring({ frame: frame - 70, fps, config: SMOOTH_SPRING });
  const expandIn = spring({ frame: frame - 24, fps, config: SMOOTH_SPRING });

  return (
    <StudioStage chapter="公众号文章摘要与毛玻璃便签" chapterIndex="04">
      <AbsoluteFill
        style={{
          padding: '124px 92px 64px',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 56,
        }}
      >
        {/* Articles glass panel */}
        <div
          style={{
            flex: 1.2,
            borderRadius: 26,
            background: COLORS.darkGlass,
            border: `1px solid ${COLORS.darkBorder}`,
            boxShadow: '0 28px 70px rgba(0,0,0,0.48), inset 0 1px 0 rgba(255,255,255,0.18)',
            padding: '26px 28px',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Newspaper size={24} color={COLORS.mint} />
            <span style={{ fontSize: 24, fontWeight: 700 }}>公众号文章摘要</span>
            <span
              style={{
                marginLeft: 'auto',
                fontSize: 16,
                color: COLORS.text3,
                padding: '4px 12px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.06)',
              }}
            >
              纯 Rust · 零 Chromium 臃肿
            </span>
          </div>

          {ARTICLES.map((a, i) => {
            const cardIn = spring({ frame: frame - i * 8, fps, config: SMOOTH_SPRING });
            return (
              <div
                key={a.title}
                style={{
                  padding: '18px 20px',
                  borderRadius: 18,
                  background: 'rgba(255,255,255,0.04)',
                  border: `1px solid ${COLORS.darkBorder}`,
                  opacity: cardIn,
                  transform: `translateY(${interpolate(cardIn, [0, 1], [20, 0])}px)`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span
                    style={{
                      padding: '3px 10px',
                      borderRadius: 999,
                      fontSize: 14,
                      fontWeight: 600,
                      color: a.tone,
                      background: a.bg,
                    }}
                  >
                    {a.status}
                  </span>
                  <span style={{ fontSize: 15, color: COLORS.text3 }}>{a.official}</span>
                </div>
                <div style={{ fontSize: 20, fontWeight: 600, marginTop: 8 }}>{a.title}</div>
                <div style={{ fontSize: 16, color: COLORS.text2, marginTop: 6, lineHeight: 1.55 }}>
                  {a.tldr}
                </div>
                {a.points.length > 0 && (
                  <div
                    style={{
                      marginTop: 10,
                      paddingTop: 10,
                      borderTop: '1px solid rgba(255,255,255,0.08)',
                      opacity: expandIn,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      fontSize: 15,
                      color: COLORS.text2,
                    }}
                  >
                    {a.points.map((pt) => (
                      <div key={pt}>• {pt}</div>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 14px',
                      borderRadius: 10,
                      background: 'rgba(46,169,142,0.2)',
                      border: '1px solid rgba(46,169,142,0.45)',
                      color: COLORS.mint,
                      fontSize: 15,
                      fontWeight: 600,
                    }}
                  >
                    <Plus size={15} /> 加入待办
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.05)',
                      color: COLORS.text2,
                      fontSize: 14,
                    }}
                  >
                    <RefreshCw size={14} /> 重新抓取
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '6px 12px',
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.05)',
                      color: COLORS.text2,
                      fontSize: 14,
                    }}
                  >
                    <ExternalLink size={14} /> 打开原文
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Right: Highlights + Pinned Glass Sticky Note */}
        <div
          style={{
            flex: 0.8,
            display: 'flex',
            flexDirection: 'column',
            gap: 32,
          }}
        >
          <div>
            <div style={{ fontSize: 44, fontWeight: 700, lineHeight: 1.2 }}>
              实测真文章<br />秒级摘要落库
            </div>
            <div style={{ fontSize: 21, color: COLORS.text2, marginTop: 14, lineHeight: 1.65 }}>
              基于 <span style={{ color: COLORS.mint }}>wechat-article-exporter</span> 解析思路，
              兼容 10 MiB HTML、<code>#js_content</code> 与备用容器，自动缓存至{' '}
              <code>article_summary</code> 表。
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 22 }}>
              <div
                style={{
                  padding: '16px 20px',
                  borderRadius: 16,
                  background: COLORS.darkGlass,
                  border: `1px solid ${COLORS.darkBorder}`,
                }}
              >
                <div style={{ fontSize: 32, fontWeight: 700, color: COLORS.mint }}>2 篇</div>
                <div style={{ fontSize: 15, color: COLORS.text3, marginTop: 4 }}>真机短链成功摘要</div>
              </div>
              <div
                style={{
                  padding: '16px 20px',
                  borderRadius: 16,
                  background: COLORS.darkGlass,
                  border: `1px solid ${COLORS.darkBorder}`,
                }}
              >
                <div style={{ fontSize: 32, fontWeight: 700, color: COLORS.mint }}>6–7 条</div>
                <div style={{ fontSize: 15, color: COLORS.text3, marginTop: 4 }}>Hy4-Flash 要点产出</div>
              </div>
            </div>
          </div>

          {/* Floating Glass Sticky Note */}
          <div
            style={{
              width: 440,
              padding: '22px 24px',
              borderRadius: 22,
              background: 'rgba(18, 32, 29, 0.72)',
              backdropFilter: 'blur(26px)',
              border: `1px solid rgba(112,239,199,0.28)`,
              borderTop: `3px solid ${COLORS.emerald}`,
              boxShadow: '0 26px 64px rgba(0,0,0,0.46), inset 0 1px 0 rgba(255,255,255,0.2)',
              transform: `translateY(${interpolate(noteIn, [0, 1], [34, 0])}px)`,
              opacity: noteIn,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: COLORS.mint, fontSize: 16 }}>
              <Pin size={16} />
              <span>独立毛玻璃便签 · 项目推进群</span>
            </div>
            <div style={{ fontSize: 23, fontWeight: 700, marginTop: 12, lineHeight: 1.45 }}>
              核对新版发布清单并同步客户
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: 22,
              }}
            >
              <span
                style={{
                  padding: '4px 12px',
                  borderRadius: 999,
                  background: 'rgba(245,184,75,0.16)',
                  color: COLORS.amber,
                  fontSize: 15,
                  fontWeight: 600,
                }}
              >
                今天 18:00
              </span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 18px',
                  borderRadius: 11,
                  background: COLORS.emerald,
                  color: '#fff',
                  fontSize: 16,
                  fontWeight: 600,
                }}
              >
                <Check size={16} strokeWidth={3} /> 完成
              </span>
            </div>
          </div>
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
