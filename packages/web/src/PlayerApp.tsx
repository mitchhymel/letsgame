import { useState, type FormEvent } from "react";
import { MAX_NAME_LENGTH, ROOM_CODE_LENGTH, type RoomSnapshot } from "@letsgame/core";
import { useServerConnection } from "./connection";
import { GAME_UIS } from "./games";
import { playerSession, savedName } from "./session";
import { StatusBadge } from "./StatusBadge";

/** The phone: join a room, wait in the lobby, then show the game's controller. */
export function PlayerApp() {
  const [notice, setNotice] = useState<string | null>(null);
  const { status, room, error, send } = useServerConnection({
    onOpen: () => {
      const s = playerSession.get();
      return s ? { type: "player:resume", code: s.code, token: s.token } : null;
    },
    onSession: (msg) => playerSession.set({ code: msg.code, token: msg.token }),
    onFatal: (message) => {
      playerSession.clear();
      setNotice(message);
    },
  });

  if (!room) {
    const resuming = !!playerSession.get() && status !== "open";
    return (
      <JoinForm
        busy={resuming}
        error={notice ?? error}
        status={status}
        onJoin={(code, name) => {
          setNotice(null);
          savedName.set(name);
          send({ type: "player:join", code, name });
        }}
      />
    );
  }

  const me = room.you.role === "player" ? room.players.find((p) => p.id === (room.you as { playerId: string }).playerId) : undefined;
  const ui = room.game ? GAME_UIS[room.game.id] : undefined;

  return (
    <div className="phone-shell">
      <header className="phone-bar">
        <span className="code">{room.code}</span>
        <span>
          {me?.name}
          {me?.isVip && <span className="vip">VIP</span>}
        </span>
        <StatusBadge status={status} />
      </header>
      <main className="phone-main">
        {room.phase === "lobby" || !room.game || !ui ? (
          <PhoneLobby room={room} send={send} />
        ) : (
          <ui.PlayerScreen view={room.game.view} room={room} sendAction={(action) => send({ type: "game:action", action })} />
        )}
      </main>
      {room.phase === "playing" && me?.isVip && (
        <footer className="phone-footer">
          <button className="ghost small" onClick={() => send({ type: "room:restart" })}>
            Restart
          </button>
          <button className="ghost small" onClick={() => send({ type: "room:backToLobby" })}>
            Back to lobby
          </button>
        </footer>
      )}
      {error && <div className="toast">{error}</div>}
    </div>
  );
}

function JoinForm(props: {
  busy: boolean;
  error: string | null;
  status: ReturnType<typeof useServerConnection>["status"];
  onJoin(code: string, name: string): void;
}) {
  const params = new URLSearchParams(location.search);
  const [code, setCode] = useState((params.get("code") ?? "").toUpperCase().slice(0, ROOM_CODE_LENGTH));
  const [name, setName] = useState(savedName.get());

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (code.length === ROOM_CODE_LENGTH && name.trim()) props.onJoin(code, name.trim());
  };

  return (
    <div className="phone-shell center">
      <h1 className="logo">letsgame</h1>
      {props.busy ? (
        <p className="muted">Rejoining your room...</p>
      ) : (
        <form className="join-form" onSubmit={submit}>
          <label>
            Room code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, ROOM_CODE_LENGTH))}
              placeholder="ABCD"
              autoCapitalize="characters"
              autoComplete="off"
              inputMode="text"
              className="code-input"
            />
          </label>
          <label>
            Your name
            <input
              value={name}
              onChange={(e) => setName(e.target.value.slice(0, MAX_NAME_LENGTH))}
              placeholder="Name"
              autoComplete="nickname"
            />
          </label>
          <button className="primary big" disabled={code.length !== ROOM_CODE_LENGTH || !name.trim() || props.status !== "open"}>
            Join
          </button>
          {props.error && <p className="error">{props.error}</p>}
        </form>
      )}
      <StatusBadge status={props.status} />
      <p className="muted small">
        Hosting on a TV? Open <a href="/host">{location.host}/host</a> there.
      </p>
    </div>
  );
}

function PhoneLobby({ room, send }: { room: RoomSnapshot; send: ReturnType<typeof useServerConnection>["send"] }) {
  const isVip = room.you.role === "player" && room.you.isVip;
  const selected = room.games.find((g) => g.id === room.selectedGameId);
  const count = room.players.length;
  const canStart = !!selected && count >= selected.minPlayers && count <= selected.maxPlayers;

  return (
    <div className="phone-lobby">
      <p className="lead">You're in! Look at the TV.</p>
      <p className="muted">{count} player{count === 1 ? "" : "s"} in the room</p>
      {isVip ? (
        <>
          <p className="muted">You're the VIP: pick a game and start when everyone's in.</p>
          <div className="game-list">
            {room.games.map((g) => (
              <button
                key={g.id}
                className={`game-card ${g.id === room.selectedGameId ? "selected" : ""}`}
                onClick={() => send({ type: "lobby:select", gameId: g.id })}
              >
                <strong>{g.name}</strong>
                <small>
                  {g.minPlayers}-{g.maxPlayers} players
                </small>
              </button>
            ))}
          </div>
          <button className="primary big" disabled={!canStart} onClick={() => send({ type: "lobby:start" })}>
            {canStart ? "Everybody's in" : selected ? `Need ${selected.minPlayers}+ players` : "Pick a game"}
          </button>
        </>
      ) : (
        <p className="muted">Waiting for the VIP to start{selected ? ` ${selected.name}` : ""}...</p>
      )}
      <GameLobbyPanel room={room} send={send} />
      <button className="ghost small leave" onClick={() => send({ type: "player:leave" })}>
        Leave room
      </button>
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
