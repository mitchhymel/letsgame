import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { GameScreenProps } from "@letsgame/core";
import "./crater-critters.css";
import { JUMP_COST, MOVE_BUDGET, TURN_MS, type CCAction, type CCHostView, type CCPlayerView, type Standing, type TurnView } from "./logic";
import { Renderer } from "./render";
import { MAX_HP, WEAPONS, type WeaponId } from "./world";

/** Re-render every `ms` so countdowns tick. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Turn clock, corrected for the time since this view arrived. */
function useTurnClock(turn: TurnView | null) {
  const receivedAt = useMemo(() => performance.now(), [turn]);
  const now = useNow(200);
  if (!turn) return { readyIn: 0, left: 0 };
  const elapsed = Math.max(0, now - receivedAt);
  const readyIn = Math.max(0, turn.readyInMs - elapsed);
  const left = Math.max(0, Math.min(TURN_MS, turn.msLeft - Math.max(0, elapsed - turn.readyInMs)));
  return { readyIn, left };
}

/* ---------------------------------- TV ---------------------------------- */

export function HostScreen({ view, sendAction }: GameScreenProps<CCHostView, CCAction>) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const renderer = new Renderer(canvas);
    rendererRef.current = renderer;
    let raf = 0;
    const loop = (t: number) => {
      renderer.draw(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Set synchronously so a new shot starts on the very next frame.
  rendererRef.current?.setView(view);
  useEffect(() => {
    rendererRef.current?.setView(view);
  }, [view]);

  const { readyIn, left } = useTurnClock(view.turn);
  const busy = rendererRef.current?.busy ?? false;

  // The server has no timers of its own: the TV tells it when the clock runs out.
  const lastTimeout = useRef(0);
  useEffect(() => {
    if (view.phase !== "playing" || !view.turn || readyIn > 0 || left > 0) return;
    const now = performance.now();
    if (now - lastTimeout.current < 1500) return;
    lastTimeout.current = now;
    sendAction({ type: "timeout" });
  });

  // While a shot replays, keep showing whose shot it was.
  const shown = useRef({ turn: view.turn, wind: view.wind });
  if (!busy || !shown.current.turn) shown.current = { turn: view.turn, wind: view.wind };
  const turn = busy ? shown.current.turn : view.turn;
  const wind = busy ? shown.current.wind : view.wind;
  const showFinal = view.phase === "final" && !busy;

  return (
    <div className="cc-host">
      <div className="cc-stage">
        <canvas ref={canvasRef} width={1920} height={1080} className="cc-canvas" />
        <div className="cc-hud" hidden={showFinal}>
          <div className="cc-hud-turn">
            {turn ? (
              <>
                <span className="cc-dot" style={{ background: turn.color }} />
                <span>
                  <b style={{ color: turn.color }}>{turn.playerName}</b> <span className="muted">with</span> <b>{turn.critterName}</b>
                </span>
                <span className="cc-chip">{WEAPONS.find((w) => w.id === turn.weapon)?.name}</span>
              </>
            ) : (
              <b>Game over</b>
            )}
          </div>
          <Wind wind={wind} />
          <div className={`cc-timer ${!busy && turn && readyIn <= 0 && left < 10_000 ? "hurry" : ""}`}>
            {turn && !busy ? Math.ceil((readyIn > 0 ? TURN_MS : left) / 1000) : ""}
          </div>
        </div>
        {turn && readyIn > 0 && !busy && (
          <div className="cc-banner">
            <span>
              <span style={{ color: turn.color }}>{turn.playerName}</span>, you're up!
            </span>
            <small>{turn.critterName} is ready. Grab your phone.</small>
          </div>
        )}
        {view.suddenDeath && view.phase === "playing" && <div className="cc-sudden">Sudden death: the tide is rising!</div>}
        {showFinal && (
          <div className="cc-final-overlay">
            <FinalCard view={view} />
          </div>
        )}
      </div>

      <div className="cc-squads">
        {view.squads.map((s) => (
          <div key={s.playerId} className={`cc-squad ${s.alive === 0 ? "out" : ""} ${turn?.playerId === s.playerId ? "active" : ""}`} style={{ borderColor: s.color }}>
            <div className="cc-squad-name">
              <span style={{ color: s.color }}>{s.name}</span>
              {!s.connected && <span className="muted small"> (offline)</span>}
            </div>
            <div className="cc-bar">
              <div style={{ width: `${(100 * s.hp) / (s.total * MAX_HP)}%`, background: s.color }} />
            </div>
            <div className="muted small">
              {s.alive}/{s.total} critters · {s.hp} HP
            </div>
          </div>
        ))}
        {view.turn && (
          <button className="ghost small cc-skip" onClick={() => sendAction({ type: "skip" })}>
            Skip turn
          </button>
        )}
      </div>
    </div>
  );
}

function Wind({ wind }: { wind: number }) {
  const strength = Math.round(Math.abs(wind) * 5);
  const arrows = strength === 0 ? "calm" : (wind > 0 ? "»" : "«").repeat(strength);
  return (
    <div className="cc-wind" title="Wind pushes rockets">
      <span className="muted small">WIND</span>
      <span className={`cc-wind-arrows ${strength === 0 ? "calm" : ""}`}>{arrows}</span>
    </div>
  );
}

function FinalCard({ view }: { view: CCHostView }) {
  return (
    <div className="cc-final">
      <p className="muted">Game over</p>
      {view.winner ? (
        <h1 style={{ color: view.winner.color }}>{view.winner.name}'s squad wins!</h1>
      ) : (
        <h1>Nobody made it!</h1>
      )}
      <StandingsList standings={view.standings} />
      <p className="muted small">The host or VIP can restart or head back to the lobby.</p>
    </div>
  );
}

function StandingsList({ standings, me }: { standings: Standing[]; me?: string }) {
  return (
    <ol className="cc-standings">
      {standings.map((s) => (
        <li key={s.playerId} className={s.playerId === me ? "me" : ""}>
          <span>
            {s.place}. <b style={{ color: s.color }}>{s.name}</b>
          </span>
          <span className="muted small">
            {s.survivors} left · {s.damageDealt} dmg
          </span>
        </li>
      ))}
    </ol>
  );
}

/* --------------------------------- Phone -------------------------------- */

export function PlayerScreen({ view, room, sendAction }: GameScreenProps<CCPlayerView, CCAction>) {
  const { readyIn, left } = useTurnClock(view.turn);
  const me = room.you.role === "player" ? room.you.playerId : undefined;

  if (view.phase === "final") {
    const mine = view.standings.find((s) => s.playerId === me);
    return (
      <div className="cc-phone">
        <p className="lead">{view.winner ? `${view.winner.name}'s squad wins!` : "Nobody made it!"}</p>
        {mine && <p className="muted">You placed #{mine.place}</p>}
        <StandingsList standings={view.standings} me={me} />
      </div>
    );
  }

  if (view.role === "spectator") {
    return (
      <div className="cc-phone">
        <p className="lead">You're watching this one</p>
        <p className="muted">You joined mid-battle. You'll get a squad next game.</p>
      </div>
    );
  }

  const turn = view.turn!;
  if (!view.myTurn) {
    return (
      <div className="cc-phone">
        <p className="lead">
          <span style={{ color: turn.color }}>{turn.playerName}</span> is taking aim...
        </p>
        <MySquad view={view} />
        <p className="muted small">Watch the TV. Your phone lights up when it's your turn.</p>
      </div>
    );
  }

  if (readyIn > 0) {
    return (
      <div className="cc-phone">
        <p className="lead" style={{ color: view.color }}>
          You're up next!
        </p>
        <p className="cc-big-count">{Math.ceil(readyIn / 1000)}</p>
        <p className="muted">{view.critterName} is getting ready. Watch the TV.</p>
        <MySquad view={view} />
      </div>
    );
  }

  return <Controls view={view} turn={turn} left={left} sendAction={sendAction} />;
}

function MySquad({ view }: { view: CCPlayerView }) {
  return (
    <ul className="cc-my-squad">
      {view.critters.map((c) => (
        <li key={c.name} className={c.alive ? "" : "out"}>
          <span>{c.alive ? c.name : `${c.name} (KO)`}</span>
          <div className="cc-bar">
            <div style={{ width: `${(100 * c.hp) / MAX_HP}%`, background: view.color }} />
          </div>
          <b>{c.hp}</b>
        </li>
      ))}
    </ul>
  );
}

function Controls({ view, turn, left, sendAction }: { view: CCPlayerView; turn: TurnView; left: number; sendAction(a: CCAction): void }) {
  const [aim, setAim] = useState({ angle: turn.angle, power: turn.power });
  // Fresh turn: start from where the server says the critter is aiming.
  useEffect(() => setAim({ angle: turn.angle, power: turn.power }), [turn.number]);

  // Stream the aim to the TV, at most ~8 times a second.
  const pending = useRef<typeof aim | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushAim = (next: typeof aim) => {
    setAim(next);
    pending.current = next;
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (pending.current) sendAction({ type: "aim", ...pending.current });
      pending.current = null;
    }, 120);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const fire = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
    sendAction({ type: "fire", angle: aim.angle, power: aim.power });
  };

  const facingLeft = Math.cos(aim.angle) < 0;
  // Elevation above the horizon, whichever way the critter faces.
  const elevation = Math.round((Math.atan2(Math.sin(aim.angle), Math.abs(Math.cos(aim.angle))) * 180) / Math.PI);
  const nudge = (dAngle: number, dPower: number) =>
    pushAim({ angle: aim.angle + (dAngle * Math.PI) / 180, power: Math.max(0, Math.min(1, aim.power + dPower)) });

  return (
    <div className="cc-phone cc-controls">
      <div className="cc-turn-head">
        <span>
          <b style={{ color: view.color }}>{view.critterName}</b>'s turn
        </span>
        <span className={`cc-timer small ${left < 10_000 ? "hurry" : ""}`}>{Math.ceil(left / 1000)}s</span>
      </div>

      <div className="cc-weapons">
        {WEAPONS.map((w) => {
          const ammo = view.ammo[w.id];
          return (
            <button
              key={w.id}
              className={turn.weapon === w.id ? "selected" : ""}
              disabled={ammo === 0}
              onClick={() => sendAction({ type: "weapon", weapon: w.id as WeaponId })}
            >
              <b>{w.name}</b>
              <small>{ammo === null ? "∞" : `x${ammo}`}</small>
            </button>
          );
        })}
      </div>
      <p className="muted small cc-blurb">{WEAPONS.find((w) => w.id === turn.weapon)?.blurb}</p>

      <AimPad angle={aim.angle} power={aim.power} color={view.color} onChange={(angle, power) => pushAim({ angle, power })} />
      <div className="cc-fine">
        <button onClick={() => nudge(facingLeft ? -1 : 1, 0)}>Aim up</button>
        <button onClick={() => nudge(facingLeft ? 1 : -1, 0)}>Aim down</button>
        <button onClick={() => nudge(0, -0.02)}>Power -</button>
        <button onClick={() => nudge(0, 0.02)}>Power +</button>
      </div>
      <p className="muted small">
        {elevation}° {facingLeft ? "left" : "right"} · power {Math.round(aim.power * 100)}% · wind{" "}
        {view.wind === 0 ? "calm" : `${view.wind > 0 ? "→" : "←"} ${Math.round(Math.abs(view.wind) * 100)}%`}
      </p>

      <div className="cc-move">
        <HoldButton onRepeat={() => sendAction({ type: "walk", dir: -1 })} disabled={turn.moveLeft <= 0}>
          ◀ Walk
        </HoldButton>
        <button disabled={turn.moveLeft < JUMP_COST} onClick={() => sendAction({ type: "jump" })}>
          Hop
        </button>
        <HoldButton onRepeat={() => sendAction({ type: "walk", dir: 1 })} disabled={turn.moveLeft <= 0}>
          Walk ▶
        </HoldButton>
      </div>
      <div className="cc-bar thin" title="Steps left">
        <div style={{ width: `${(100 * turn.moveLeft) / MOVE_BUDGET}%`, background: "var(--muted)" }} />
      </div>

      <button className="primary big cc-fire" onClick={fire}>
        FIRE!
      </button>
    </div>
  );
}

/** Drag anywhere on the pad: direction is where the shot goes, distance from the centre is power. */
function AimPad({ angle, power, color, onChange }: { angle: number; power: number; color: string; onChange(angle: number, power: number): void }) {
  const ref = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);
  const R = 90;

  const update = (e: ReactPointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const dx = ((e.clientX - rect.left) / rect.width) * 200 - 100;
    const dy = ((e.clientY - rect.top) / rect.height) * 200 - 100;
    if (Math.hypot(dx, dy) < 4) return;
    onChange(Math.atan2(-dy, dx), Math.min(1, Math.hypot(dx, dy) / R));
  };

  const tipX = Math.cos(angle) * power * R;
  const tipY = -Math.sin(angle) * power * R;
  return (
    <svg
      ref={ref}
      className="cc-pad"
      viewBox="-100 -100 200 200"
      onPointerDown={(e) => {
        dragging.current = true;
        capture(e);
        update(e);
      }}
      onPointerMove={(e) => dragging.current && update(e)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      <circle r={R} className="cc-pad-ring" />
      <circle r={R / 2} className="cc-pad-ring faint" />
      <line x1={-R} x2={R} y1={0} y2={0} className="cc-pad-ring faint" />
      <line y1={-R} y2={R} x1={0} x2={0} className="cc-pad-ring faint" />
      <line x1={0} y1={0} x2={tipX} y2={tipY} stroke={color} strokeWidth={8} strokeLinecap="round" />
      <circle cx={tipX} cy={tipY} r={11} fill="#fff" stroke={color} strokeWidth={4} />
      <circle r={6} fill={color} />
    </svg>
  );
}

/** Keep getting pointer events while a finger drags off the element. */
function capture(e: ReactPointerEvent) {
  try {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  } catch {
    // Synthetic or already-released pointers can't be captured; harmless.
  }
}

/** Fires on press, then repeats while held. */
function HoldButton({ onRepeat, disabled, children }: { onRepeat(): void; disabled?: boolean; children: ReactNode }) {
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const latest = useRef(onRepeat);
  latest.current = onRepeat;
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (disabled) stop();
  }, [disabled]);
  return (
    <button
      disabled={disabled}
      onPointerDown={(e) => {
        capture(e);
        stop();
        latest.current();
        timer.current = setInterval(() => latest.current(), 130);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}
