import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { GameScreenProps, LobbyPanelProps } from "@letsgame/core";
import { Dial } from "./Dial";
import "./dialed-in.css";
import {
  BANDS,
  CUSTOM_WEIGHT,
  MAX_CLUE_LENGTH,
  MAX_SIDE_LENGTH,
  RATINGS,
  STARTING_CARDS,
  type DialAction,
  type DialHostView,
  type DialLobbyAction,
  type DialLobbyView,
  type DialPlayerView,
} from "./logic";

const NEEDLE = "#ffffff";
const NEEDLE_AGREED = "#7cf29c";

/* ---------------------------------- TV ---------------------------------- */

export function HostScreen({ view, sendAction }: GameScreenProps<DialHostView, DialAction>) {
  if (view.phase === "final") return <Final score={view.score} rating={view.rating} bullseyes={view.bullseyes} big />;

  const lockedCount = view.guessers.filter((g) => g.locked).length;
  const allLocked = lockedCount > 0 && lockedCount === view.guessers.length;
  const showNeedle = view.phase === "guess" || view.phase === "reveal";

  return (
    <div className="di-host">
      <Header round={view.round} totalRounds={view.totalRounds} score={view.score} />

      <div className="di-host-stage">
        <div className="di-host-dial">
          <Dial
            left={view.spectrum.left}
            right={view.spectrum.right}
            target={view.target}
            needles={showNeedle ? [{ value: view.needle, color: allLocked ? NEEDLE_AGREED : NEEDLE }] : []}
          />
          <div className="di-clue">
            {view.phase === "clue" ? (
              <span className="muted">
                <b>{view.clueGiver.name}</b> is thinking of a clue...
              </span>
            ) : (
              <>
                <span className="muted">{view.clueGiver.name} says</span>
                <span className="di-clue-text">"{view.clue}"</span>
              </>
            )}
          </div>
        </div>

        <aside className="di-host-side">
          {view.phase === "guess" && (
            <>
              <h2>
                Agreed: {lockedCount}/{view.guessers.length}
              </h2>
              <p className="muted">Talk it out and move the needle together. Moving it unlocks everyone.</p>
              <ul className="di-guessers">
                {view.guessers.map((g) => (
                  <li key={g.playerId} className={g.locked ? "locked" : ""}>
                    {g.name} {g.locked ? "✓" : "..."}
                  </li>
                ))}
              </ul>
              <div className="row">
                <button className="primary" onClick={() => sendAction({ type: "reveal" })}>
                  Reveal now
                </button>
                <button className="ghost" onClick={() => sendAction({ type: "skip" })}>
                  Skip card
                </button>
              </div>
            </>
          )}
          {view.phase === "clue" && (
            <>
              <HowToPlay />
              <button className="ghost" onClick={() => sendAction({ type: "skip" })}>
                Skip {view.clueGiver.name}'s turn
              </button>
            </>
          )}
          {view.phase === "reveal" && (
            <>
              <RoundResult points={view.roundPoints ?? 0} bullseye={view.bullseye} big />
              <button className="primary big" onClick={() => sendAction({ type: "next" })}>
                {view.round >= view.totalRounds ? "See your rating" : "Next card"}
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function Header({ round, totalRounds, score }: { round: number; totalRounds: number; score: number }) {
  return (
    <div className="di-round">
      <span>
        Card {round} of {totalRounds}
        {totalRounds > STARTING_CARDS && <span className="di-bonus"> (+{totalRounds - STARTING_CARDS} bonus)</span>}
      </span>
      <span>Team score: {score}</span>
    </div>
  );
}

function HowToPlay() {
  return (
    <div className="di-how">
      <h2>How to play</h2>
      <p>You're all one team. The clue giver sees a secret spot on the dial and gives a one-line clue.</p>
      <p>Everyone else shares one needle. Anyone can move it, and everyone has to lock in on the same spot.</p>
      <p>
        Points: {BANDS.map((b) => `${b.points} if within ${b.within}`).join(", ")}. A bullseye (★) also adds a bonus card. You start with {STARTING_CARDS} cards.
      </p>
    </div>
  );
}

function RoundResult({ points, bullseye, big }: { points: number; bullseye: boolean; big?: boolean }) {
  return (
    <div className={`di-result ${big ? "big" : ""}`}>
      <div className="di-result-points">{points > 0 ? `+${points}` : "No points"}</div>
      {bullseye && <div className="di-result-bonus">Bullseye! Bonus card added</div>}
    </div>
  );
}

/* --------------------------------- Phone -------------------------------- */

export function PlayerScreen({ view, sendAction }: GameScreenProps<DialPlayerView, DialAction>) {
  if (view.phase === "final") return <Final score={view.score} rating={view.rating} />;

  if (view.role === "clueGiver") return <ClueGiver view={view} sendAction={sendAction} />;

  if (view.phase === "clue") {
    return (
      <div className="di-phone">
        <PhoneHeader view={view} />
        <p className="lead">{view.clueGiverName} is giving the clue.</p>
        <Dial left={view.spectrum.left} right={view.spectrum.right} />
        <p className="muted">Get ready to guess together...</p>
      </div>
    );
  }

  if (view.phase === "guess") {
    if (view.role === "spectator") {
      return (
        <div className="di-phone">
          <PhoneHeader view={view} />
          <p className="di-clue-text">"{view.clue}"</p>
          <Dial left={view.spectrum.left} right={view.spectrum.right} needles={[{ value: view.needle, color: NEEDLE }]} />
        </div>
      );
    }
    return <Guesser view={view} sendAction={sendAction} />;
  }

  // Reveal
  return (
    <div className="di-phone">
      <PhoneHeader view={view} />
      <RoundResult points={view.roundPoints ?? 0} bullseye={view.bullseye} />
      <Dial left={view.spectrum.left} right={view.spectrum.right} target={view.target} needles={[{ value: view.needle, color: NEEDLE }]} />
    </div>
  );
}

function PhoneHeader({ view }: { view: DialPlayerView }) {
  return (
    <div className="di-phone-header">
      <span>
        Card {view.round}/{view.totalRounds}
      </span>
      <span>Team: {view.score}</span>
    </div>
  );
}

function ClueGiver({ view, sendAction }: { view: DialPlayerView; sendAction(a: DialAction): void }) {
  const [clue, setClue] = useState("");

  if (view.phase !== "clue") {
    return (
      <div className="di-phone">
        <PhoneHeader view={view} />
        {view.phase === "guess" ? (
          <p className="lead">Your team is guessing. No hints!</p>
        ) : (
          <RoundResult points={view.roundPoints ?? 0} bullseye={view.bullseye} />
        )}
        <Dial left={view.spectrum.left} right={view.spectrum.right} target={view.target} needles={[{ value: view.needle, color: NEEDLE }]} />
        {view.phase === "guess" && (
          <p className="muted">
            {view.lockedCount}/{view.guesserCount} agreed
          </p>
        )}
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (clue.trim()) sendAction({ type: "clue", clue: clue.trim() });
  };

  return (
    <div className="di-phone">
      <PhoneHeader view={view} />
      <p className="lead">You're the clue giver!</p>
      <p className="muted">Only you can see the target. Give a clue that lands on it.</p>
      <Dial left={view.spectrum.left} right={view.spectrum.right} target={view.target} />
      <form className="di-clue-form" onSubmit={submit}>
        <input
          value={clue}
          onChange={(e) => setClue(e.target.value.slice(0, MAX_CLUE_LENGTH))}
          placeholder="Your clue"
          autoComplete="off"
        />
        <button className="primary big" disabled={!clue.trim()}>
          Send clue
        </button>
      </form>
      {view.rerollsLeft > 0 && (
        <button className="ghost small" onClick={() => sendAction({ type: "reroll" })}>
          New card ({view.rerollsLeft} left)
        </button>
      )}
    </div>
  );
}

/** How often a dragging phone sends the needle position. */
const MOVE_INTERVAL_MS = 60;
/** After a local drag, ignore server echoes for this long so the needle doesn't jump back. */
const LOCAL_GRACE_MS = 400;

/**
 * The shared needle as seen from one phone: follows the server, except while
 * this phone is dragging it, and sends throttled "move" actions.
 */
function useSharedNeedle(serverValue: number, sendAction: (a: DialAction) => void) {
  const [value, setValue] = useState(serverValue);
  const lastLocal = useRef(0);
  const latest = useRef(serverValue);
  const lastSent = useRef(serverValue);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (Date.now() - lastLocal.current > LOCAL_GRACE_MS) {
      setValue(serverValue);
      latest.current = serverValue;
      lastSent.current = serverValue;
    }
  }, [serverValue]);

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (latest.current !== lastSent.current) {
      lastSent.current = latest.current;
      sendAction({ type: "move", value: latest.current });
    }
  }, [sendAction]);

  const move = useCallback(
    (v: number) => {
      lastLocal.current = Date.now();
      latest.current = v;
      setValue(v);
      if (timer.current) return;
      flush();
      timer.current = setTimeout(() => {
        timer.current = null;
        flush();
      }, MOVE_INTERVAL_MS);
    },
    [flush],
  );

  return { value, move, flush };
}

function Guesser({ view, sendAction }: { view: DialPlayerView; sendAction(a: DialAction): void }) {
  const { value, move, flush } = useSharedNeedle(view.needle, sendAction);
  const allLocked = view.lockedCount > 0 && view.lockedCount === view.guesserCount;

  const lock = () => {
    flush();
    sendAction({ type: "lock", value });
  };

  return (
    <div className="di-phone">
      <PhoneHeader view={view} />
      <p className="muted">{view.clueGiverName}'s clue</p>
      <p className="di-clue-text">"{view.clue}"</p>
      <Dial
        left={view.spectrum.left}
        right={view.spectrum.right}
        needles={[{ value, color: view.iLocked || allLocked ? NEEDLE_AGREED : NEEDLE }]}
        onChange={move}
      />
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e) => move(Number(e.target.value))}
        className="di-range"
        aria-label="Team guess"
      />
      <p className="muted">
        One needle for the whole team. Moving it unlocks everyone. {view.lockedCount}/{view.guesserCount} agreed.
      </p>
      {view.iLocked ? (
        <>
          <p className="lead">Locked in! Waiting for the rest of the team.</p>
          <button className="ghost" onClick={() => sendAction({ type: "unlock" })}>
            Unlock
          </button>
        </>
      ) : (
        <button className="primary big" onClick={lock}>
          Lock it in
        </button>
      )}
    </div>
  );
}

/* -------------------------------- Lobby --------------------------------- */

export function LobbyPanel({ view, room, sendAction }: LobbyPanelProps<DialLobbyView, DialLobbyAction>) {
  const isTv = room.you.role === "host";
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const total = view.builtInCount + view.customCount;
  const othersCount = view.byPlayer.reduce((n, p) => n + p.count, 0);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!left.trim() || !right.trim()) return;
    sendAction({ type: "addSpectrum", left: left.trim(), right: right.trim() });
    setLeft("");
    setRight("");
  };

  return (
    <section className={`di-lobby ${isTv ? "tv" : ""}`}>
      <h2>Deck</h2>
      {view.canPickDeck ? (
        <div className="di-decks" role="radiogroup" aria-label="Deck">
          {view.decks.map((d) => (
            <button
              key={d.id}
              role="radio"
              aria-checked={d.id === view.deckId}
              className={d.id === view.deckId ? "primary small" : "ghost small"}
              onClick={() => d.id !== view.deckId && sendAction({ type: "selectDeck", deckId: d.id })}
            >
              {d.name} ({d.count})
            </button>
          ))}
        </div>
      ) : (
        <p>
          <b>{view.decks.find((d) => d.id === view.deckId)?.name}</b> <span className="muted small">({view.builtInCount} spectrums, picked by the host or VIP)</span>
        </p>
      )}
      <h2>Custom spectrums ({view.customCount})</h2>
      <p className="muted small">
        {isTv
          ? `Add your own from your phone. They're secret until drawn, join the deck for this room and come up ${CUSTOM_WEIGHT}x as often.`
          : `Add your own pair of opposites. Only you can see yours. They join the deck for this room and come up ${CUSTOM_WEIGHT}x as often.`}{" "}
        {view.usedCount > 0 && `${view.usedCount} of ${total} played so far; no repeats until they've all come up.`}
      </p>
      {!isTv && (
        <form className="di-lobby-form" onSubmit={submit}>
          <input value={left} onChange={(e) => setLeft(e.target.value.slice(0, MAX_SIDE_LENGTH))} placeholder="Left (e.g. Cold)" autoComplete="off" />
          <input value={right} onChange={(e) => setRight(e.target.value.slice(0, MAX_SIDE_LENGTH))} placeholder="Right (e.g. Hot)" autoComplete="off" />
          <button className="primary" disabled={!left.trim() || !right.trim()}>
            Add
          </button>
        </form>
      )}
      {view.mine.length > 0 && (
        <ul className="di-custom-list">
          {view.mine.map((c) => (
            <li key={c.id}>
              <span>
                <b>{c.left}</b> ↔ <b>{c.right}</b>
              </span>
              <button className="icon" title="Remove" onClick={() => sendAction({ type: "removeSpectrum", id: c.id })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {view.byPlayer.length > 0 && (
        <p className="di-custom-others muted small">
          {isTv ? "" : `+${othersCount} secret from others: `}
          {view.byPlayer.map((p) => `${p.name} ${p.count}`).join(" · ")}
        </p>
      )}
    </section>
  );
}

/* -------------------------------- Shared -------------------------------- */

function Final({ score, rating, bullseyes, big }: { score: number; rating: string | null; bullseyes?: number; big?: boolean }) {
  return (
    <div className={`di-final ${big ? "big" : ""}`}>
      <div className="di-final-main">
        <p className="muted">Game over</p>
        <div className="di-final-score">{score}</div>
        <h1>{rating}</h1>
        {bullseyes !== undefined && bullseyes > 0 && (
          <p className="muted">
            {bullseyes} bullseye{bullseyes === 1 ? "" : "s"} earned {bullseyes} bonus card{bullseyes === 1 ? "" : "s"}
          </p>
        )}
        <p className="muted small">The host or VIP can restart or head back to the lobby.</p>
      </div>
      {big && (
        <ol className="di-ratings">
          {RATINGS.map((r, i) => {
            const next = RATINGS[i + 1];
            const range = next ? `${r.min}–${next.min - 1}` : `${r.min}+`;
            return (
              <li key={r.min} className={r.title === rating ? "current" : ""}>
                <span>{range}</span>
                <span>{r.title}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
