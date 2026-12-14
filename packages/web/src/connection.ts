import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, RoomSnapshot, ServerMessage } from "@letsgame/core";

export type Status = "connecting" | "open" | "reconnecting" | "replaced";

interface Options {
  /** Called on every (re)connect; return the message that attaches us to a room, if any. */
  onOpen(): ClientMessage | null;
  onSession(msg: Extract<ServerMessage, { type: "session" }>): void;
  /** Our stored seat is gone (room closed, kicked). */
  onFatal(message: string): void;
}

/**
 * One WebSocket to the server that reconnects on its own with backoff, and
 * re-attaches to the room each time it comes back.
 */
export function useServerConnection(opts: Options) {
  const [status, setStatus] = useState<Status>("connecting");
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setStatus("open");
        const first = optsRef.current.onOpen();
        if (first) ws.send(JSON.stringify(first));
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as ServerMessage;
        if (msg.type === "room") {
          setRoom(msg.room);
          setError(null);
        } else if (msg.type === "session") {
          optsRef.current.onSession(msg);
        } else if (msg.type === "error") {
          if (msg.replaced) {
            // Another tab owns this seat now. Don't fight it for the seat.
            closed = true;
            setStatus("replaced");
          } else if (msg.fatal) {
            setRoom(null);
            optsRef.current.onFatal(msg.message);
          }
          setError(msg.message);
        }
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (closed) return;
        setStatus("reconnecting");
        const delay = Math.min(10_000, 500 * 2 ** attempt++);
        timer = setTimeout(connect, delay);
      };
    };

    connect();

    // Phones throttle background tabs; reconnect right away when we come back.
    const onVisible = () => {
      if (document.visibilityState === "visible" && !wsRef.current && !closed) {
        clearTimeout(timer);
        attempt = 0;
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      wsRef.current?.close();
    };
  }, []);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    else setError("Not connected, retrying...");
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { status, room, error, send, clearError };
}
