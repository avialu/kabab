import "./utils/migrateStorage"; // must stay first
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles/global.css';
import './styles/rtl.css';
import {
  IS_ONLINE,
  LEGACY_ROOM_ID,
  access,
  captureJoinKeyFromUrl,
  getRoomIdFromPath,
  setCurrentRoom,
} from './online/access';
import { AccessGate } from './online/AccessGate';
import { Home } from './online/Home';

/**
 * Online mode routes:
 *   /r/<room>?k=<key>   a game (the invitation link)
 *   /                   home: create a game, or reopen one of yours
 *   /?k=<key>           invitation links from before rooms existed -> /r/main,
 *                       which no longer exists (the page then says so)
 * Local/LAN mode: always the game.
 */
function pickScreen(): React.ReactNode {
  if (!IS_ONLINE || window.location.pathname === '/demo') return <App />;

  const room = getRoomIdFromPath();
  if (!room) {
    const legacyKey = new URL(window.location.href).searchParams.get('k');
    if (legacyKey) {
      window.location.replace(`/r/${LEGACY_ROOM_ID}?k=${encodeURIComponent(legacyKey)}`);
      return null;
    }
    return <Home />;
  }

  setCurrentRoom(room);
  captureJoinKeyFromUrl(room);
  if (!access.hasAccess(room)) return <AccessGate />;
  access.rememberRoom(room);
  return <App />;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>{pickScreen()}</ErrorBoundary>
  </React.StrictMode>
);
