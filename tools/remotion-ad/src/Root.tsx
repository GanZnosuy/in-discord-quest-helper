import React from 'react';
import { Composition } from 'remotion';
import { SpotifyProAd } from './SpotifyProAd';

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="SpotifyProAd"
      component={SpotifyProAd}
      durationInFrames={450}
      fps={30}
      width={720}
      height={404}
    />
  );
};
