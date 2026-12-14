import { useEffect, useState, type FormEvent } from "react";
import type { GameScreenProps } from "@letsgame/core";
import { Dial, PLAYER_COLORS } from "./Dial";
import "./dialed-in.css";
import { BANDS, MAX_CLUE_LENGTH, type DialAction, type DialHostView, type DialPlayerView, type ScoreRow } from "./logic";

/* ---------------------------------- TV ---------------------------------- */

export function HostScreen({ view, room, sendAction }: GameScreenProps<DialHostView, DialAction>) {
  const colorOf = (playerId: string) => PLAYER_COLORS[Math.max(0, room.players.findIndex((p) => p.id === playerId)) % PLAYER_COLORS.length]!;

  if (view.phase === "final") return <FinalScores scores={view.scores} big />;

  const lockedCount = view.guessers.filter((g) => g.locked).length;
  const needles =
    view.phase === "reveal"
      ? view.guessers.filter((g) => g.value !== null).map((g) => ({ value: g.value!, color: colorOf(g.playerId), label: g.name }))
      : [];

  return (
    <div className="di-host">
      <div className="di-round">
        Round {view.round} of {view.totalRounds}
      </div>

      <div className="di-host-stage">
        <div className="di-host-dial">
          <Dial left={view.spectrum.left} right={view.spectrum.right} target={view.target} needles={needles} />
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
                Locked in: {lockedCount}/{view.guessers.length}
              </h2>
              <ul className="di-guessers">
                {view.guessers.map((g) => (
                  <li key={g.playerId} className={g.locked ? "locked" : ""}>
                    {g.name} {g.locked ? "✓" : "..."}
                  </li>
                ))}
              </ul>
              <div className="row">
                <button className="primary" disabled={lockedCount === 0} onClick={() => sendAction({ type: "reveal" })}>
                  Reveal now
                </button>
                <button className="ghost" onClick={() => sendAction({ type: "skip" })}>
                  Skip round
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
              <h2>This round</h2>
              <ul className="di-results">
                {[...view.guessers]
                  .sort((a, b) => (b.points ?? -1) - (a.points ?? -1))
                  .map((g) => (
                    <li key={g.playerId}>
                      <span style={{ color: colorOf(g.playerId) }}>{g.name}</span>
                      <b>{g.points === null ? "no guess" : `+${g.points}`}</b>
                    </li>
                  ))}
                <li className="giver">
                  <span>{view.clueGiver.name} (clue)</span>
                  <b>+{view.clueGiverPoints}</b>
                </li>
              </ul>
              <ScoreList scores={view.scores} />
              <button className="primary big" onClick={() => sendAction({ type: "next" })}>
                {view.round >= view.totalRounds ? "Final scores" : "Next round"}
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function HowToPlay() {
  return (
    <div className="di-how">
      <h2>How to play</h2>
      <p>The clue giver sees a secret spot on the dial and gives a one-line clue.</p>
      <p>Everyone else turns the dial on their phone to where they think it is.</p>
      <p>
        Points: {BANDS.map((b) => `${b.points} if within ${b.within}`).join(", ")}. The clue giver gets the average.
      </p>
    </div>
  );
}

/* --------------------------------- Phone -------------------------------- */

export function PlayerScreen({ view, sendAction }: GameScreenProps<DialPlayerView, DialAction>) {
  if (view.phase === "final") return <FinalScores scores={view.scores} />;

  if (view.role === "clueGiver") return <ClueGiver view={view} sendAction={sendAction} />;

  if (view.phase === "clue") {
    return (
      <div className="di-phone">
        <p className="lead">{view.clueGiverName} is giving the clue.</p>
        <Dial left={view.spectrum.left} right={view.spectrum.right} />
        <p className="muted">Get ready to guess...</p>
      </div>
    );
  }

  if (view.phase === "guess") return <Guesser view={view} sendAction={sendAction} />;

  // Reveal
  return (
    <div className="di-phone">
      <p className="lead">{view.myRoundPoints === null ? "No guess this round" : `You got +${view.myRoundPoints}`}</p>
      <Dial
        left={view.spectrum.left}
        right={view.spectrum.right}
        target={view.target}
        needles={view.myGuess !== null ? [{ value: view.myGuess, color: "#ffffff" }] : []}
      />
      <p className="muted">Look at the TV for everyone's guesses.</p>
    </div>
  );
}

function ClueGiver({ view, sendAction }: { view: DialPlayerView; sendAction(a: DialAction): void }) {
  const [clue, setClue] = useState("");

  if (view.phase !== "clue") {
    return (
      <div className="di-phone">
        <p className="lead">{view.phase === "guess" ? "Everyone's guessing your clue" : `You got +${view.myRoundPoints ?? 0}`}</p>
        <Dial left={view.spectrum.left} right={view.spectrum.right} target={view.target} />
        {view.phase === "guess" && (
          <p className="muted">
            {view.lockedCount}/{view.guesserCount} locked in. No hints!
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

function Guesser({ view, sendAction }: { view: DialPlayerView; sendAction(a: DialAction): void }) {
  const locked = view.myGuess !== null;
  const [value, setValue] = useState(view.myGuess ?? 50);
  useEffect(() => {
    if (view.myGuess !== null) setValue(view.myGuess);
  }, [view.myGuess]);

  return (
    <div className="di-phone">
      <p className="muted">{view.clueGiverName}'s clue</p>
      <p className="di-clue-text">"{view.clue}"</p>
      <Dial
        left={view.spectrum.left}
        right={view.spectrum.right}
        needles={[{ value, color: locked ? "#7cf29c" : "#ffffff" }]}
        onChange={setValue}
        disabled={locked}
      />
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        disabled={locked}
        onChange={(e) => setValue(Number(e.target.value))}
        className="di-range"
        aria-label="Your guess"
      />
      {locked ? (
        <>
          <p className="lead">Locked in! Waiting on others ({view.lockedCount}/{view.guesserCount})</p>
          <button className="ghost" onClick={() => sendAction({ type: "unlock" })}>
            Change my guess
          </button>
        </>
      ) : (
        <button className="primary big" onClick={() => sendAction({ type: "lock", value })}>
          Lock it in
        </button>
      )}
    </div>
  );
}

/* -------------------------------- Shared -------------------------------- */

function ScoreList({ scores }: { scores: ScoreRow[] }) {
  return (
    <ol className="di-scores">
      {scores.map((s) => (
        <li key={s.playerId}>
          <span>{s.name}</span>
          <b>{s.score}</b>
        </li>
      ))}
    </ol>
  );
}

function FinalScores({ scores, big }: { scores: ScoreRow[]; big?: boolean }) {
  const winner = scores[0];
  return (
    <div className={`di-final ${big ? "big" : ""}`}>
      <p className="muted">Game over</p>
      {winner && <h1>{winner.name} wins!</h1>}
      <ScoreList scores={scores} />
      <p className="muted small">The host or VIP can restart or head back to the lobby.</p>
    </div>
  );
}
