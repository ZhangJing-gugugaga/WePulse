import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORS, FONT } from '../theme';

interface StudioStageProps {
  chapter?: string;
  chapterIndex?: string;
  lightAura?: number; // 0 = dark studio, 1 = sunlit desktop mood
  children: React.ReactNode;
}

export const StudioStage: React.FC<StudioStageProps> = ({
  chapter,
  chapterIndex,
  lightAura = 0,
  children,
}) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const driftX = Math.sin(frame / 75) * 40;
  const driftY = Math.cos(frame / 90) * 28;
  const progress = interpolate(frame, [0, durationInFrames], [0, 1], {
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill
      style={{
        fontFamily: FONT,
        color: COLORS.text1,
        background: `linear-gradient(145deg, ${COLORS.bgDeep} 0%, ${COLORS.bgMid} 55%, #091618 100%)`,
        overflow: 'hidden',
      }}
    >
      {/* Subtle animated emerald/teal aurora */}
      <div
        style={{
          position: 'absolute',
          inset: -120,
          background: `
            radial-gradient(640px 460px at ${24 + driftX * 0.12}% ${26 + driftY * 0.1}%, rgba(46,169,142,0.22), transparent 72%),
            radial-gradient(560px 440px at ${78 - driftX * 0.1}% ${72 - driftY * 0.12}%, rgba(92,225,230,0.14), transparent 70%),
            radial-gradient(480px 360px at 52% 10%, rgba(245,184,75,0.07), transparent 70%)
          `,
        }}
      />

      {/* Optional bright wallpaper sweep for light-glass showcase */}
      {lightAura > 0 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            opacity: lightAura,
            background:
              'linear-gradient(135deg, #DDEAE6 0%, #CEE0DC 45%, #E4EEF2 100%)',
          }}
        />
      )}

      {/* Ultra-fine studio grid */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          opacity: lightAura > 0.5 ? 0.16 : 0.08,
          backgroundImage: `linear-gradient(${lightAura > 0.5 ? 'rgba(16,36,33,0.2)' : 'rgba(255,255,255,0.35)'} 1px, transparent 1px),
            linear-gradient(90deg, ${lightAura > 0.5 ? 'rgba(16,36,33,0.2)' : 'rgba(255,255,255,0.35)'} 1px, transparent 1px)`,
          backgroundSize: '72px 72px',
          maskImage: 'radial-gradient(circle at 50% 50%, black 40%, transparent 92%)',
        }}
      />

      {/* Top minimal chapter indicator */}
      {chapter && (
        <div
          style={{
            position: 'absolute',
            top: 40,
            left: 64,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '8px 18px',
            borderRadius: 999,
            background:
              lightAura > 0.5 ? 'rgba(255,255,255,0.6)' : 'rgba(14,24,22,0.58)',
            border: `1px solid ${lightAura > 0.5 ? COLORS.lightBorder : COLORS.darkBorder}`,
            backdropFilter: 'blur(16px)',
            fontSize: 20,
            fontWeight: 600,
            color: lightAura > 0.5 ? COLORS.lightText1 : COLORS.text1,
            letterSpacing: '0.02em',
            zIndex: 50,
          }}
        >
          <span
            style={{
              width: 9,
              height: 9,
              borderRadius: '50%',
              background: COLORS.mint,
              boxShadow: `0 0 12px ${COLORS.mint}`,
            }}
          />
          {chapterIndex && (
            <span style={{ opacity: 0.6, fontVariantNumeric: 'tabular-nums' }}>
              {chapterIndex}
            </span>
          )}
          <span>{chapter}</span>
        </div>
      )}

      {/* Main scene content */}
      {children}

      {/* Minimal bottom progress bar inside scene */}
      <div
        style={{
          position: 'absolute',
          left: 64,
          right: 64,
          bottom: 28,
          height: 2,
          borderRadius: 2,
          background:
            lightAura > 0.5 ? 'rgba(16,36,33,0.1)' : 'rgba(255,255,255,0.1)',
        }}
      >
        <div
          style={{
            width: `${progress * 100}%`,
            height: '100%',
            borderRadius: 2,
            background: `linear-gradient(90deg, ${COLORS.emerald}, ${COLORS.mint})`,
          }}
        />
      </div>
    </AbsoluteFill>
  );
};
