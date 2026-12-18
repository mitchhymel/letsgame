import { describe, expect, it } from "vitest";
import { defineGame, GameError, type ServerMessage } from "@letsgame/core";
import { RoomManager, type Connection } from "./rooms";

// A tiny game: players add to a shared counter; only the VIP can see a secret.
const counter = defineGame<{ n: number; secret: string }, { type: "add" }, { n: number }, { n: number; secret?: string }>({
  meta: { id: "counter", name: "Counter", description: "", minPlayers: 2, maxPlayers: 4 },
  setup: () => ({ n: 0, secret: "shh" }),
  handleAction(state, actor, action) {
    if (action?.type !== "add") throw new GameError("nope");
    if (actor.kind !== "player") throw new GameError("players only");
    state.n += 1;
  },
  hostView: (s) => ({ n: s.n }),
  playerView: (s, id, ctx) => (id === ctx.vipId ? { n: s.n, secret: s.secret } : { n: s.n }),
  handleLobbyAction(_actor, action, ctx) {
    if ((action as { type?: string })?.type !== "note") throw new GameError("bad lobby action");
    ctx.roomData.notes = ((ctx.roomData.notes as number) ?? 0) + 1;
  },
  lobbyView: (ctx, viewer) => ({ notes: (ctx.roomData.notes as number) ?? 0, tv: viewer.role === "host" }),
});

class FakeConn implements Connection {
  messages: ServerMessage[] = [];
  closed = false;
  send(msg: ServerMessage) {
    this.messages.push(msg);
  }
  close() {
    this.closed = true;
  }
  last<T extends ServerMessage["type"]>(type: T) {
    return [...this.messages].reverse().find((m) => m.type === type) as Extract<ServerMessage, { type: T }> | undefined;
  }
}

function setup() {
  let t = 0;
  const mgr = new RoomManager([counter], { now: () => t });
  const host = new FakeConn();
  mgr.handle(host, { type: "host:create" });
  const code = host.last("session")!.code;
  const join = (name: string) => {
    const c = new FakeConn();
    mgr.handle(c, { type: "player:join", code, name });
    return c;
  };
  return { mgr, host, code, join, tick: (ms: number) => (t += ms) };
}

describe("RoomManager", () => {
  it("creates a room with a 4 letter code and lets players join", () => {
    const { host, code, join } = setup();
    expect(code).toMatch(/^[A-Z]{4}$/);
    const a = join("Ann");
    join("Bob");
    const room = host.last("room")!.room;
    expect(room.players.map((p) => p.name)).toEqual(["Ann", "Bob"]);
    expect(room.players[0]!.isVip).toBe(true);
    expect(a.last("room")!.room.you).toMatchObject({ role: "player", isVip: true });
  });

  it("rejects bad codes and duplicate names", () => {
    const { mgr, code, join } = setup();
    join("Ann");
    const dup = join("ann");
    expect(dup.last("error")!.message).toMatch(/already has that name/);
    const lost = new FakeConn();
    mgr.handle(lost, { type: "player:join", code: code === "ZZZZ" ? "YYYY" : "ZZZZ", name: "X" });
    expect(lost.last("error")!.message).toMatch(/No room/);
  });

  it("starts, applies actions, and hides secrets from non-VIPs", () => {
    const { mgr, host, join } = setup();
    const a = join("Ann");
    mgr.handle(a, { type: "lobby:start" });
    expect(a.last("error")!.message).toMatch(/at least 2/);
    const b = join("Bob");
    mgr.handle(b, { type: "lobby:start" });
    expect(b.last("error")!.message).toMatch(/host or VIP/);
    mgr.handle(a, { type: "lobby:start" });
    mgr.handle(b, { type: "game:action", action: { type: "add" } });
    expect(host.last("room")!.room.game).toEqual({ id: "counter", view: { n: 1 } });
    expect(a.last("room")!.room.game!.view).toEqual({ n: 1, secret: "shh" });
    expect(b.last("room")!.room.game!.view).toEqual({ n: 1 });
    mgr.handle(host, { type: "game:action", action: { type: "add" } });
    expect(host.last("error")!.message).toBe("players only");
  });

  it("lets a player reconnect into the same seat with their token", () => {
    const { mgr, host, code, join } = setup();
    const a = join("Ann");
    const token = a.last("session")!.token;
    const id = a.last("session")!.playerId;
    mgr.disconnect(a);
    expect(host.last("room")!.room.players[0]!.connected).toBe(false);
    const a2 = new FakeConn();
    mgr.handle(a2, { type: "player:resume", code, token });
    expect(a2.last("session")!.playerId).toBe(id);
    expect(host.last("room")!.room.players[0]!.connected).toBe(true);

    const bad = new FakeConn();
    mgr.handle(bad, { type: "player:resume", code, token: "nope" });
    expect(bad.last("error")).toMatchObject({ fatal: true });
  });

  it("a second tab takes over the seat and the first is told to stop", () => {
    const { mgr, code, join } = setup();
    const a = join("Ann");
    const a2 = new FakeConn();
    mgr.handle(a2, { type: "player:resume", code, token: a.last("session")!.token });
    expect(a.last("error")).toMatchObject({ replaced: true });
    expect(a.closed).toBe(true);
  });

  it("host can resume, kick players, and rooms are swept when idle", () => {
    const { mgr, host, code, join, tick } = setup();
    const a = join("Ann");
    const hostToken = host.last("session")!.token;
    mgr.disconnect(host);
    const host2 = new FakeConn();
    mgr.handle(host2, { type: "host:resume", code, token: hostToken });
    expect(host2.last("room")!.room.hostConnected).toBe(true);

    mgr.handle(host2, { type: "lobby:kick", playerId: a.last("session")!.playerId! });
    expect(a.last("error")).toMatchObject({ fatal: true });
    expect(host2.last("room")!.room.players).toHaveLength(0);

    mgr.disconnect(host2);
    tick(10);
    mgr.sweep(5);
    expect(mgr.rooms.has(code)).toBe(false);
  });

  it("ignores garbage messages", () => {
    const { mgr } = setup();
    const c = new FakeConn();
    mgr.handle(c, null as never);
    mgr.handle(c, { type: "game:action", action: 1 });
    expect(c.messages.every((m) => m.type === "error")).toBe(true);
  });

  it("runs lobby actions for the selected game and keeps its room data across games", () => {
    const { mgr, host, join } = setup();
    const a = join("Ann");
    join("Bob");
    mgr.handle(a, { type: "lobby:gameAction", gameId: "counter", action: { type: "note" } });
    expect(host.last("room")!.room.lobby).toEqual({ gameId: "counter", view: { notes: 1, tv: true } });
    expect(a.last("room")!.room.lobby).toEqual({ gameId: "counter", view: { notes: 1, tv: false } });

    mgr.handle(a, { type: "lobby:gameAction", gameId: "other", action: { type: "note" } });
    expect(a.last("error")!.message).toMatch(/isn't selected/);

    mgr.handle(host, { type: "lobby:start" });
    expect(host.last("room")!.room.lobby).toBeNull();
    mgr.handle(a, { type: "lobby:gameAction", gameId: "counter", action: { type: "note" } });
    expect(a.last("error")!.message).toMatch(/already started/);

    mgr.handle(host, { type: "room:backToLobby" });
    mgr.handle(a, { type: "lobby:gameAction", gameId: "counter", action: { type: "note" } });
    expect(host.last("room")!.room.lobby!.view).toMatchObject({ notes: 2 });
  });
});
