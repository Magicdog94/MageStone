import { useEffect } from 'react';
import { Scene } from './three/Scene';
import { SceneBoundary } from './ui/SceneBoundary';
import { BotDriver } from './ui/BotDriver';
import { HUD } from './ui/HUD';
import { AlphaWelcome } from './ui/AlphaWelcome';
import { QuickStart } from './ui/QuickStart';
import { CopyrightNotice } from './ui/CopyrightNotice';
import { LoadingGate } from './ui/LoadingGate';
import { OrientationGate } from './ui/OrientationGate';
import { TutorialCoach } from './ui/tutorial/TutorialCoach';
import { EntryScreens } from './ui/screens/Screens';
import { MusicToggle } from './ui/MusicToggle';
import { FullscreenToggle } from './ui/FullscreenToggle';
import { useMusic } from './audio/music';
import { initSfx } from './audio/sfx';
import { useNet } from './net/useNet';
import { initSessionKeeper } from './net/sessionKeeper';
import { useGame } from './store';
import './App.css';

export default function App() {
  const screen = useNet((s) => s.screen);
  const init = useNet((s) => s.init);
  useEffect(() => init(), [init]);
  // Autosave the live match so a tab the browser reloads or discards while the
  // player is in another window comes straight back (after init has restored).
  useEffect(() => initSessionKeeper(), []);
  // Bumped when the browser takes the WebGL context away: remount a fresh scene.
  const sceneEpoch = useGame((s) => s.sceneEpoch);
  const cvd = useGame((s) => s.settings.cvd);

  // Compact phone layout: a body class scopes the CSS overrides so it also
  // reaches the entry screens, modals and floating toggles (Settings → Layout).
  const layout = useGame((s) => s.settings.layout);
  useEffect(() => {
    document.body.classList.toggle('ui-mobile', layout === 'mobile');
    return () => document.body.classList.remove('ui-mobile');
  }, [layout]);

  // Entry screens vs in-game: lets the floating toggles reposition on the
  // landing/lobby (mobile pins them top-right there, clear of the footer).
  useEffect(() => {
    document.body.classList.toggle('on-entry', screen !== 'game');
    return () => document.body.classList.remove('on-entry');
  }, [screen]);

  // Autoplay is blocked until the player interacts, so kick off the score on the
  // first gesture anywhere (a landing button, the board, etc.). It then plays
  // continuously across screens — the audio graph is a singleton in audio/music.
  useEffect(() => {
    const begin = () => useMusic.getState().start();
    window.addEventListener('pointerdown', begin, { once: true });
    return () => window.removeEventListener('pointerdown', begin);
  }, []);

  // Route the score: the title theme on the entry screens, the adventure loop
  // once a match is on the board (crossfades inside audio/music).
  useEffect(() => {
    useMusic.getState().setScene(screen === 'game' ? 'game' : 'menu');
  }, [screen]);

  // Sound effects: UI clicks + game events (moves, clashes, dice, horns…).
  useEffect(() => initSfx(), []);

  return (
    <>
      {screen !== 'game' ? (
        <EntryScreens />
      ) : (
        <div className="app">
          {/* A physics/WebGL crash must never take the HUD + bots down with it. */}
          <SceneBoundary>
            <Scene key={`${sceneEpoch}-${cvd ? 'cvd' : 'std'}`} />
          </SceneBoundary>
          <HUD key={cvd ? 'cvd' : 'std'} />
          <BotDriver />
          <AlphaWelcome />
          <QuickStart />
          {/* Cover the board with "Loading Game" until the 3D assets are ready. */}
          <LoadingGate />
          {/* Guided tutorial: spotlights + notes that drive the game itself. */}
          <TutorialCoach />
          <div className="brand">
            Mage<span>Stone</span> <em>prototype</em>
          </div>
        </div>
      )}
      <MusicToggle />
      <FullscreenToggle />
      {/* Mobile-only: prompt to rotate when the phone is held in portrait. */}
      <OrientationGate />
      {/* Blocking copyright / alpha notice — sits over everything on first load
          (the front page) until acknowledged. */}
      <CopyrightNotice />
    </>
  );
}
