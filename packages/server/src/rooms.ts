import { randomBytes, randomUUID } from "node:crypto";
import {
  GameError,
  MAX_NAME_LENGTH,
  MAX_PLAYERS_PER_ROOM,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  type Actor,
  type ClientMessage,
  type GameContext,
  type GameModule,
  type Player,
  type RoomSnapshot,
  type ServerMessage,
  type Viewer,
} from "@letsgame/core";

/** Anything we can push messages to: a WebSocket in production, a fake in tests. */
export interface Connection {
  send(msg: ServerMessage): void;
  close(): void;
}

interface PlayerRecord extends Player {
  token: string;
  conn: Connection | null;
}

interface RunningGame {
  module: GameModule<any, any, any, any>;
  state: unknown;
}

export interface Clock {
  now(): number;
}

/** What a socket is attached to, once it has created/joined a room. */
type Attachment = { room: Room; role: "host" } | { room: Room; role: "player"; playerId: string };

export class Room {
  readonly hostToken = newToken();
  hostConn: Connection | null = null;
  readonly players = new Map<string, PlayerRecord>();
  phase: "lobby" | "playing" = "lobby";
  selectedGameId: string | null;
  game: RunningGame | null = null;
  /** Each game's GameContext.roomData, keyed by game id. Lives as long as the room. */
  readonly gameData = new Map<string, Record<string, unknown>>();
  lastActivity: number;

  constructor(
    readonly code: string,
    private readonly games: GameModule<any, any, any, any>[],
    private readonly clock: Clock,
    private readonly random: () => number,
  ) {
    this.selectedGameId = games[0]?.meta.id ?? null;
    this.lastActivity = clock.now();
  }

  get playerList(): PlayerRecord[] {
    // Map keeps insertion order, which is join order.
    return [...this.players.values()];
  }

  get vipId(): string | null {
    return this.playerList[0]?.id ?? null;
  }

  get hasConnections(): boolean {
    return this.hostConn !== null || this.playerList.some((p) => p.conn !== null);
  }

  context(gameId = this.game?.module.meta.id ?? this.selectedGameId ?? ""): GameContext {
    let roomData = this.gameData.get(gameId);
    if (!roomData) this.gameData.set(gameId, (roomData = {}));
    return {
      roomData,
      players: this.playerList.map(({ id, name, connected, joinedAt }) => ({ id, name, connected, joinedAt })),
      vipId: this.vipId,
      random: this.random,
      now: () => this.clock.now(),
    };
  }

  snapshotFor(viewer: Viewer): RoomSnapshot {
    const vipId = this.vipId;
    let game: RoomSnapshot["game"] = null;
    if (this.game) {
      const ctx = this.context();
      const view =
        viewer.role === "host"
          ? this.game.module.hostView(this.game.state, ctx)
          : this.game.module.playerView(this.game.state, viewer.playerId, ctx);
      game = { id: this.game.module.meta.id, view };
    }
    let lobby: RoomSnapshot["lobby"] = null;
    const selected = this.games.find((g) => g.meta.id === this.selectedGameId);
    if (this.phase === "lobby" && selected?.lobbyView) {
      lobby = { gameId: selected.meta.id, view: selected.lobbyView(this.context(selected.meta.id), viewer) };
    }
    return {
      code: this.code,
      phase: this.phase,
      players: this.playerList.map((p) => ({ id: p.id, name: p.name, connected: p.connected, isVip: p.id === vipId })),
      hostConnected: this.hostConn !== null,
      games: this.games.map((g) => g.meta),
      selectedGameId: this.selectedGameId,
      you: viewer,
      game,
      lobby,
    };
  }

  /** Push a fresh, per-viewer snapshot to everyone connected. */
  broadcast(): void {
    this.lastActivity = this.clock.now();
    this.hostConn?.send({ type: "room", room: this.snapshotFor({ role: "host" }) });
    const vipId = this.vipId;
    for (const p of this.players.values()) {
      p.conn?.send({
        type: "room",
        room: this.snapshotFor({ role: "player", playerId: p.id, isVip: p.id === vipId }),
      });
    }
  }
}

export class RoomManager {
  readonly rooms = new Map<string, Room>();
  private readonly attachments = new Map<Connection, Attachment>();

  constructor(
    private readonly games: GameModule<any, any, any, any>[],
    private readonly clock: Clock = { now: () => Date.now() },
    private readonly random: () => number = Math.random,
  ) {}

  /** Handle one message from a connection. Never throws. */
  handle(conn: Connection, msg: ClientMessage): void {
    try {
      this.dispatch(conn, msg);
    } catch (err) {
      const message = err instanceof GameError || err instanceof RoomError ? err.message : "Something went wrong";
      if (!(err instanceof GameError || err instanceof RoomError)) console.error(err);
      conn.send({ type: "error", message, fatal: err instanceof RoomError && err.fatal });
    }
  }

  /** A socket went away. The seat is kept so the same phone can reconnect. */
  disconnect(conn: Connection): void {
    const att = this.attachments.get(conn);
    this.attachments.delete(conn);
    if (!att) return;
    const { room } = att;
    if (att.role === "host") {
      if (room.hostConn === conn) room.hostConn = null;
    } else {
      const p = room.players.get(att.playerId);
      if (p && p.conn === conn) {
        p.conn = null;
        p.connected = false;
        this.notifyConnectionChange(room, p);
      }
    }
    room.broadcast();
  }

  /** Drop rooms nobody has been connected to for `idleMs`. */
  sweep(idleMs: number): void {
    const now = this.clock.now();
    for (const [code, room] of this.rooms) {
      if (!room.hasConnections && now - room.lastActivity > idleMs) this.rooms.delete(code);
    }
  }

  private dispatch(conn: Connection, msg: ClientMessage): void {
    if (!msg || typeof msg !== "object" || typeof (msg as { type?: unknown }).type !== "string") {
      throw new RoomError("Bad message");
    }
    switch (msg.type) {
      case "host:create":
        return this.createRoom(conn);
      case "host:resume":
        return this.resumeHost(conn, str(msg.code).toUpperCase(), str(msg.token));
      case "player:join":
        return this.joinRoom(conn, str(msg.code).toUpperCase(), str(msg.name));
      case "player:resume":
        return this.resumePlayer(conn, str(msg.code).toUpperCase(), str(msg.token));
    }

    const att = this.attachments.get(conn);
    if (!att) throw new RoomError("Join a room first");
    const { room } = att;
    const actor: Actor =
      att.role === "host" ? { kind: "host" } : { kind: "player", playerId: att.playerId, isVip: att.playerId === room.vipId };
    const isController = actor.kind === "host" || actor.isVip;

    switch (msg.type) {
      case "player:leave": {
        if (att.role !== "player") throw new RoomError("Only players can leave");
        this.removePlayer(room, att.playerId);
        conn.send({ type: "error", message: "You left the room", fatal: true });
        return;
      }
      case "lobby:select": {
        if (!isController) throw new RoomError("Only the host or VIP can pick the game");
        if (room.phase !== "lobby") throw new RoomError("A game is already running");
        if (!this.games.some((g) => g.meta.id === msg.gameId)) throw new RoomError("Unknown game");
        room.selectedGameId = msg.gameId;
        return room.broadcast();
      }
      case "lobby:start":
      case "room:restart": {
        if (!isController) throw new RoomError("Only the host or VIP can start");
        if (msg.type === "lobby:start" && room.phase !== "lobby") throw new RoomError("A game is already running");
        if (msg.type === "room:restart" && room.phase !== "playing") throw new RoomError("No game to restart");
        const module = this.games.find((g) => g.meta.id === room.selectedGameId);
        if (!module) throw new RoomError("Pick a game first");
        const count = room.players.size;
        if (count < module.meta.minPlayers) throw new RoomError(`${module.meta.name} needs at least ${module.meta.minPlayers} players`);
        if (count > module.meta.maxPlayers) throw new RoomError(`${module.meta.name} allows at most ${module.meta.maxPlayers} players`);
        room.game = { module, state: module.setup(room.context(module.meta.id)) };
        room.phase = "playing";
        return room.broadcast();
      }
      case "lobby:gameAction": {
        if (room.phase !== "lobby") throw new RoomError("The game has already started");
        const module = this.games.find((g) => g.meta.id === room.selectedGameId);
        if (!module?.handleLobbyAction || msg.gameId !== module.meta.id) throw new RoomError("That game isn't selected");
        module.handleLobbyAction(actor, msg.action, room.context(module.meta.id));
        return room.broadcast();
      }
      case "lobby:kick": {
        if (att.role !== "host") throw new RoomError("Only the host can remove players");
        const target = room.players.get(str(msg.playerId));
        if (!target) throw new RoomError("No such player");
        target.conn?.send({ type: "error", message: "You were removed from the room", fatal: true });
        this.removePlayer(room, target.id);
        return;
      }
      case "room:backToLobby": {
        if (!isController) throw new RoomError("Only the host or VIP can end the game");
        room.game = null;
        room.phase = "lobby";
        return room.broadcast();
      }
      case "game:action": {
        if (!room.game) throw new RoomError("No game is running");
        room.game.module.handleAction(room.game.state, actor, msg.action, room.context());
        return room.broadcast();
      }
      default:
        throw new RoomError("Unknown message");
    }
  }

  private createRoom(conn: Connection): void {
    this.detach(conn);
    let code: string;
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET[Math.floor(this.random() * ROOM_CODE_ALPHABET.length)]).join("");
    } while (this.rooms.has(code));
    const room = new Room(code, this.games, this.clock, this.random);
    this.rooms.set(code, room);
    this.attachHost(conn, room);
  }

  private resumeHost(conn: Connection, code: string, token: string): void {
    const room = this.rooms.get(code);
    if (!room || room.hostToken !== token) throw new RoomError("That room has closed", true);
    this.detach(conn);
    this.attachHost(conn, room);
  }

  private attachHost(conn: Connection, room: Room): void {
    // One TV per room: a newer host tab replaces the old one.
    if (room.hostConn && room.hostConn !== conn) {
      const old = room.hostConn;
      this.attachments.delete(old);
      old.send({ type: "error", message: "This room was opened on another screen", replaced: true });
      old.close();
    }
    room.hostConn = conn;
    this.attachments.set(conn, { room, role: "host" });
    conn.send({ type: "session", role: "host", code: room.code, token: room.hostToken });
    room.broadcast();
  }

  private joinRoom(conn: Connection, code: string, rawName: string): void {
    const room = this.rooms.get(code);
    if (!room) throw new RoomError("No room with that code");
    const name = rawName.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
    if (!name) throw new RoomError("Enter a name");
    if (room.players.size >= MAX_PLAYERS_PER_ROOM) throw new RoomError("That room is full");
    if (room.playerList.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new RoomError("Someone in the room already has that name");
    }
    this.detach(conn);
    const player: PlayerRecord = {
      id: randomUUID(),
      name,
      connected: true,
      joinedAt: this.clock.now(),
      token: newToken(),
      conn,
    };
    room.players.set(player.id, player);
    this.attachments.set(conn, { room, role: "player", playerId: player.id });
    if (room.game?.module.onPlayerJoin) room.game.module.onPlayerJoin(room.game.state, player, room.context());
    conn.send({ type: "session", role: "player", code: room.code, token: player.token, playerId: player.id });
    room.broadcast();
  }

  private resumePlayer(conn: Connection, code: string, token: string): void {
    const room = this.rooms.get(code);
    const player = room && room.playerList.find((p) => p.token === token);
    if (!room || !player) throw new RoomError("Your seat in that room is gone", true);
    this.detach(conn);
    if (player.conn && player.conn !== conn) {
      // Same player opened a second tab: the newest wins.
      const old = player.conn;
      this.attachments.delete(old);
      old.send({ type: "error", message: "You rejoined from another tab", replaced: true });
      old.close();
    }
    player.conn = conn;
    const wasConnected = player.connected;
    player.connected = true;
    this.attachments.set(conn, { room, role: "player", playerId: player.id });
    if (!wasConnected) this.notifyConnectionChange(room, player);
    conn.send({ type: "session", role: "player", code: room.code, token: player.token, playerId: player.id });
    room.broadcast();
  }

  private removePlayer(room: Room, playerId: string): void {
    const player = room.players.get(playerId);
    if (!player) return;
    room.players.delete(playerId);
    if (player.conn) this.attachments.delete(player.conn);
    if (room.game?.module.onPlayerLeave) {
      try {
        room.game.module.onPlayerLeave(room.game.state, player, room.context());
      } catch (err) {
        console.error(err);
      }
    }
    room.broadcast();
  }

  private notifyConnectionChange(room: Room, player: PlayerRecord): void {
    if (!room.game?.module.onConnectionChange) return;
    try {
      room.game.module.onConnectionChange(room.game.state, player, room.context());
    } catch (err) {
      console.error(err);
    }
  }

  /** A socket switching rooms (or roles) lets go of its old seat first. */
  private detach(conn: Connection): void {
    if (this.attachments.has(conn)) this.disconnect(conn);
  }
}

export class RoomError extends Error {
  constructor(message: string, readonly fatal = false) {
    super(message);
  }
}

function newToken(): string {
  return randomBytes(18).toString("base64url");
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
