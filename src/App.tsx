import { useCallback, useEffect, useState } from 'react';
import type { UserSettings } from './types';
import { getRoomCodeFromUrl, loadSettings, saveSettings } from './lib/settings';
import { Lobby } from './components/Lobby';
import { RoomView } from './components/RoomView';
import { SettingsModal } from './components/SettingsModal';

export function App() {
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  const [initialRoom] = useState<string>(() => getRoomCodeFromUrl());
  const [activeRoom, setActiveRoom] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [isCapturingKey, setIsCapturingKey] = useState(false);
  const [micLevel, setMicLevel] = useState(0);

  const handleSettingsChange = useCallback((next: UserSettings) => {
    setSettings(next);
    saveSettings(next);
  }, []);

  const handleJoin = useCallback(
    (roomCode: string, nickname: string) => {
      const updated: UserSettings = { ...settings, nickname };
      handleSettingsChange(updated);
      setActiveRoom(roomCode);

      // Update browser URL cleanly so page shows the shareable room URL
      const url = new URL(window.location.href);
      url.searchParams.set('room', roomCode);
      window.history.replaceState({}, '', url.toString());
    },
    [settings, handleSettingsChange]
  );

  const handleLeave = useCallback(() => {
    setActiveRoom(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  }, []);

  useEffect(() => {
    document.title = activeRoom
      ? `${activeRoom} — MamiSes`
      : 'MamiSes — Sesli Sohbet & Yayın';
  }, [activeRoom]);

  return (
    <div className="h-full w-full">
      {activeRoom ? (
        <RoomView
          roomCode={activeRoom}
          settings={settings}
          onSettingsChange={handleSettingsChange}
          onLeave={handleLeave}
          onOpenSettings={() => setSettingsOpen(true)}
          isCapturingKey={isCapturingKey}
          onCapturingKeyChange={setIsCapturingKey}
          onMicLevelChange={setMicLevel}
        />
      ) : (
        <Lobby
          initialRoomCode={initialRoom}
          settings={settings}
          onSettingsChange={handleSettingsChange}
          onJoin={handleJoin}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={handleSettingsChange}
        micLevel={micLevel}
        onCapturingKeyChange={setIsCapturingKey}
      />
    </div>
  );
}

export default App;
