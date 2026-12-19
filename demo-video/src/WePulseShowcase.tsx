import React from 'react';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { IntroScene } from './scenes/IntroScene';
import { ArchitectureScene } from './scenes/ArchitectureScene';
import { IslandDwellScene } from './scenes/IslandDwellScene';
import { GlassPanelScene } from './scenes/GlassPanelScene';
import { ArticlesAndNoteScene } from './scenes/ArticlesAndNoteScene';
import { SettingsPipelineScene } from './scenes/SettingsPipelineScene';
import { OutroScene } from './scenes/OutroScene';

export const FPS = 30;

// 7 scenes with 6 transitions of 15 frames each (90f overlap)
// 180 + 210 + 360 + 420 + 300 + 210 + 180 - 90 = 1770 frames = 59.0s
const T = 15;
export const TOTAL_FRAMES = 180 + 210 + 360 + 420 + 300 + 210 + 180 - 6 * T;

export const WePulseShowcase: React.FC = () => {
  return (
    <TransitionSeries>
      <TransitionSeries.Sequence durationInFrames={180}>
        <IntroScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={210}>
        <ArchitectureScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={slide({ direction: 'from-right' })}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={360}>
        <IslandDwellScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={420}>
        <GlassPanelScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={slide({ direction: 'from-right' })}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={300}>
        <ArticlesAndNoteScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={210}>
        <SettingsPipelineScene />
      </TransitionSeries.Sequence>
      <TransitionSeries.Transition
        presentation={fade()}
        timing={linearTiming({ durationInFrames: T })}
      />
      <TransitionSeries.Sequence durationInFrames={180}>
        <OutroScene />
      </TransitionSeries.Sequence>
    </TransitionSeries>
  );
};
