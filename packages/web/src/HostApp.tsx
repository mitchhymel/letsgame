import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { RoomSnapshot } from "@letsgame/core";
import { useServerConnection } from "./connection";
import { GAME_UIS } from "./games";
import { hostSession } from "./session";
import { StatusBadge } from "./StatusBadge";

/** The TV screen: creates a room, shows the code, and renders the running game. */
export function HostApp() {
  const { status, room, error, send, clearError } = useServerConnection({
    onOpen: () => {
      const s = hostSession.get();
      return s ? { type: "host:resume", code: s.code, token: s.token } : { type: "host:create" };
    },
    onSession: (msg) => hostSession.set({ code: msg.code, token: msg.token }),
    onFatal: () => {
      // Room is gone (server restarted, or opened on another screen). Start fresh.
      hostSession.clear();
      send({ type: "host:create" });
    },
  });

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(clearError, 4000);
    return () => clearTimeout(t);
  }, [error, clearError]);

  if (!room) {
    return (
      <div className="host-shell center">
        <h1 className="logo">letsgame</h1>
        <p className="muted">Setting up a room...</p>
        <StatusBadge status={status} />
      </div>
    );
  }

  const ui = room.game ? GAME_UIS[room.game.id] : undefined;

  return (
    <div className="host-shell">
      <header className="host-bar">
        <span className="logo small">letsgame</span>
        <span className="host-bar-code">
          Join at <b>{location.host}</b> with code <b className="code">{room.code}</b>
        </span>
        {room.phase === "playing" && (
          <button className="ghost" onClick={() => send({ type: "room:backToLobby" })}>
            Back to lobby
          </button>
        )}
        <StatusBadge status={status} />
      </header>
      <main className="host-main">
        {room.phase === "lobby" || !room.game || !ui ? (
          <HostLobby room={room} send={send} />
        ) : (
          <ui.HostScreen
            view={room.game.view}
            room={room}
            sendAction={(action) => send({ type: "game:action", action })}
          />
        )}
      </main>
      {error && <div className="toast">{error}</div>}
    </div>
  );
}

function HostLobby({ room, send }: { room: RoomSnapshot; send: ReturnType<typeof useServerConnection>["send"] }) {
  const joinUrl = `${location.origin}/?code=${room.code}`;
  const [qr, setQr] = useState("");
  useEffect(() => {
    QRCode.toString(joinUrl, { type: "svg", margin: 1, color: { dark: "#14112a", light: "#ffffff" } }).then(setQr);
  }, [joinUrl]);

  const selected = room.games.find((g) => g.id === room.selectedGameId);
  const count = room.players.length;
  const canStart = !!selected && count >= selected.minPlayers && count <= selected.maxPlayers;

  return (
    <div className="lobby">
      <section className="lobby-join">
        <p className="muted">Grab your phone and go to</p>
        <p className="big-url">{location.host}</p>
        <p className="muted">Room code</p>
        <p className="room-code">{room.code}</p>
        {qr && <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />}
        <GameLobbyPanel room={room} send={send} />
      </section>

      <section className="lobby-side">
        <h2>Players ({count})</h2>
        {count === 0 && <p className="muted">Waiting for players to join...</p>}
        <ul className="player-grid">
          {room.players.map((p) => (
            <li key={p.id} className={p.connected ? "" : "offline"}>
              <span>
                {p.name}
                {p.isVip && <span className="vip">VIP</span>}
              </span>
              <button className="icon" title={`Remove ${p.name}`} onClick={() => send({ type: "lobby:kick", playerId: p.id })}>
                ×
              </button>
            </li>
          ))}
        </ul>

        <h2>Game</h2>
        <div className="game-list">
          {room.games.map((g) => (
            <button
              key={g.id}
              className={`game-card ${g.id === room.selectedGameId ? "selected" : ""}`}
              onClick={() => send({ type: "lobby:select", gameId: g.id })}
            >
              <strong>{g.name}</strong>
              <span>{g.description}</span>
              <small>
                {g.minPlayers}-{g.maxPlayers} players
              </small>
            </button>
          ))}
        </div>

        <button className="primary big" disabled={!canStart} onClick={() => send({ type: "lobby:start" })}>
          {canStart ? `Start ${selected!.name}` : selected ? `Need ${selected.minPlayers}+ players` : "Pick a game"}
        </button>
        <p className="muted small">The VIP can also pick and start from their phone.</p>
      </section>
    </div>
  );
}

/** The selected game's own lobby setup, if it has one. */
function GameLobbyPanel({ room, send }: { room: RoomSnapshot; send: ReturnType<typeof useServerConnection>["send"] }) {
  const Panel = room.lobby ? GAME_UIS[room.lobby.gameId]?.LobbyPanel : undefined;
  if (!room.lobby || !Panel) return null;
  const gameId = room.lobby.gameId;
  return <Panel view={room.lobby.view} room={room} sendAction={(action) => send({ type: "lobby:gameAction", gameId, action })} />;
}
