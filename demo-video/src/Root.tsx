import React from 'react';
import { Composition } from 'remotion';
import { WePulseShowcase, TOTAL_FRAMES, FPS } from './WePulseShowcase';

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="WePulseShowcase"
      component={WePulseShowcase}
      durationInFrames={TOTAL_FRAMES}
      fps={FPS}
      width={1920}
      height={1080}
    />
  );
};
