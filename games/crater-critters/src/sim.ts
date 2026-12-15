/**
 * Server-side physics. A shot (or a jump, or a fall) is simulated start to
 * finish the moment it happens, in fixed steps, and the result is recorded as
 * an Anim: paths, explosions, damage and deaths with timestamps. The TV plays
 * the Anim back; the server has already moved on to the final state.
 */
import { CRITTER_RADIUS, WORLD_W, type Crater, type Terrain, type WeaponId } from "./world.js";

export const GRAVITY = 620;
/** Launch speed at full power, in world units per second. */
export const MAX_SPEED = 820;
/** Wind of 1.0 pushes rockets this hard, in units per second squared. */
export const WIND_FORCE = 260;
export const DYNAMITE_SPEED = 340;
const DT = 1 / 60;
const MAX_SIM_SECONDS = 20;
const FALL_DAMAGE_SPEED = 470;

export type TrackKind = WeaponId | "bomblet" | "critter";

export interface Anim {
  seq: number;
  /** Total length in ms, including a short pause at the end. */
  duration: number;
  /** Index into the game's crater list of this anim's first crater; explosions[i] made craters[craterStart + i]. */
  craterStart: number;
  /** Flattened [tMs, x, y, tMs, x, y, ...] paths. */
  tracks: { id: string; kind: TrackKind; pts: number[] }[];
  explosions: { t: number; x: number; y: number; r: number }[];
  damages: { t: number; id: string; amount: number }[];
  deaths: { t: number; id: string; drowned: boolean }[];
  splashes: { t: number; x: number }[];
  /** HP of every living critter before this anim, so the TV can count it down. */
  hpBefore: Record<string, number>;
}

export interface SimCritter {
  id: string;
  ownerId: string;
  x: number;
  y: number;
  hp: number;
  alive: boolean;
}

export interface SimWorld {
  terrain: Terrain;
  critters: SimCritter[];
  craters: Crater[];
  waterY: number;
  /** -1..1 */
  wind: number;
}

export interface SimResult {
  anim: Omit<Anim, "seq">;
  /** Damage dealt by explosions, per critter owner hit (for stats). */
  damageTo: Record<string, number>;
}

interface Body {
  id: string;
  kind: TrackKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  fuse: number | null;
  /** Shooter's critter, ignored by the projectile for a moment after launch. */
  ignore: string | null;
  critter: SimCritter | null;
  pts: number[];
  done: boolean;
}

const EXPLOSIVES: Record<Exclude<TrackKind, "critter">, { r: number; dmg: number; impact: boolean; wind: boolean; fuse: number | null; bounce: number }> = {
  rocket: { r: 40, dmg: 50, impact: true, wind: true, fuse: null, bounce: 0 },
  grenade: { r: 38, dmg: 46, impact: false, wind: false, fuse: 3, bounce: 0.45 },
  cluster: { r: 24, dmg: 22, impact: true, wind: false, fuse: null, bounce: 0 },
  bomblet: { r: 18, dmg: 16, impact: true, wind: false, fuse: null, bounce: 0 },
  dynamite: { r: 64, dmg: 75, impact: false, wind: false, fuse: 3, bounce: 0.2 },
};

class Simulation {
  readonly bodies: Body[] = [];
  readonly anim: Omit<Anim, "seq">;
  readonly damageTo: Record<string, number> = {};
  t = 0;
  private nextId = 0;

  constructor(private readonly w: SimWorld) {
    this.anim = {
      duration: 0,
      craterStart: w.craters.length,
      tracks: [],
      explosions: [],
      damages: [],
      deaths: [],
      splashes: [],
      hpBefore: Object.fromEntries(w.critters.filter((c) => c.alive).map((c) => [c.id, c.hp])),
    };
  }

  get ms(): number {
    return Math.round(this.t * 1000);
  }

  spawn(kind: TrackKind, x: number, y: number, vx: number, vy: number, extra: Partial<Body> = {}): Body {
    const spec = kind === "critter" ? null : EXPLOSIVES[kind];
    const body: Body = {
      id: extra.critter?.id ?? `${kind}${this.nextId++}`,
      kind,
      x,
      y,
      vx,
      vy,
      age: 0,
      fuse: spec?.fuse ?? null,
      ignore: null,
      critter: null,
      pts: [],
      done: false,
      ...extra,
    };
    this.record(body);
    this.bodies.push(body);
    return body;
  }

  /** Knock a critter loose (or let it fall). Reuses its body if it is already flying. */
  launchCritter(c: SimCritter, vx: number, vy: number): void {
    const existing = this.bodies.find((b) => b.critter === c && !b.done);
    if (existing) {
      existing.vx += vx;
      existing.vy += vy;
      return;
    }
    // A critter flying for the second time in one anim keeps one track.
    const old = this.bodies.find((b) => b.critter === c);
    if (old) {
      old.done = false;
      old.x = c.x;
      old.y = c.y;
      old.vx = vx;
      old.vy = vy;
      this.record(old);
      return;
    }
    this.spawn("critter", c.x, c.y, vx, vy, { critter: c });
  }

  record(b: Body): void {
    const n = b.pts.length;
    // Skip duplicate points so resting bodies don't bloat the track.
    if (n >= 3 && b.pts[n - 2] === Math.round(b.x) && b.pts[n - 1] === Math.round(b.y)) return;
    b.pts.push(this.ms, Math.round(b.x), Math.round(b.y));
  }

  run(): SimResult {
    this.dropUnsupported();
    let step = 0;
    while (this.bodies.some((b) => !b.done) && this.t < MAX_SIM_SECONDS) {
      this.t += DT;
      step++;
      for (const b of [...this.bodies]) {
        if (b.done) continue;
        if (b.critter) this.stepCritter(b);
        else this.stepProjectile(b);
        if (step % 2 === 0 || b.done) this.record(b);
      }
    }
    // Anything still flying at the cap is dropped where it is.
    for (const b of this.bodies) if (!b.done && b.critter) this.settle(b);
    const end = this.ms;
    for (const c of this.w.critters) {
      if (c.alive && c.hp <= 0) this.kill(c, false, end + 200);
    }
    for (const b of this.bodies) {
      if (b.pts.length >= 3) this.anim.tracks.push({ id: b.id, kind: b.kind, pts: b.pts });
    }
    this.anim.duration = end + (this.anim.deaths.length ? 1400 : 900);
    return { anim: this.anim, damageTo: this.damageTo };
  }

  private stepProjectile(b: Body): void {
    const spec = EXPLOSIVES[b.kind as Exclude<TrackKind, "critter">];
    b.age += DT;
    b.vy += GRAVITY * DT;
    if (spec.wind) b.vx += this.w.wind * WIND_FORCE * DT;
    if (b.fuse !== null && b.age >= b.fuse) return this.explode(b);

    const dist = Math.hypot(b.vx, b.vy) * DT;
    const n = Math.max(1, Math.ceil(dist / 3));
    for (let i = 0; i < n; i++) {
      const nx = b.x + (b.vx * DT) / n;
      const ny = b.y + (b.vy * DT) / n;
      if (spec.impact && (this.w.terrain.solid(nx, ny) || this.critterAt(nx, ny, b))) {
        b.x = nx;
        b.y = ny;
        return this.explode(b);
      }
      if (!spec.impact && this.w.terrain.solid(nx, ny)) {
        // Bounce off whichever axis hit, losing energy.
        const hitX = this.w.terrain.solid(nx, b.y);
        const hitY = this.w.terrain.solid(b.x, ny);
        if (hitX || !hitY) b.vx = -b.vx * spec.bounce;
        if (hitY || !hitX) b.vy = -b.vy * spec.bounce;
        b.vx *= 0.85;
        if (Math.abs(b.vy) < 25) b.vy = 0;
        return;
      }
      b.x = nx;
      b.y = ny;
      if (this.offWorld(b)) return;
    }
  }

  private stepCritter(b: Body): void {
    const c = b.critter!;
    const { terrain } = this.w;
    b.vy += GRAVITY * DT;
    const dist = Math.hypot(b.vx, b.vy) * DT;
    const n = Math.max(1, Math.ceil(dist / 2));
    for (let i = 0; i < n; i++) {
      const nx = b.x + (b.vx * DT) / n;
      if (terrain.bodyBlocked(nx, b.y)) {
        b.vx = -b.vx * 0.3;
      } else {
        b.x = nx;
      }
      const ny = b.y + (b.vy * DT) / n;
      if (terrain.bodyBlocked(b.x, ny)) {
        if (b.vy > 0) {
          if (b.vy > FALL_DAMAGE_SPEED) this.hurt(c, Math.round((b.vy - FALL_DAMAGE_SPEED) / 10), null);
          return this.settle(b);
        }
        b.vy = 0;
      } else {
        b.y = ny;
      }
      if (b.y - CRITTER_RADIUS > this.w.waterY) {
        b.done = true;
        c.x = b.x;
        c.y = b.y;
        this.anim.splashes.push({ t: this.ms, x: Math.round(b.x) });
        this.kill(c, true, this.ms);
        return;
      }
    }
    c.x = b.x;
    c.y = b.y;
  }

  /** Come to rest: snap down onto the ground. */
  private settle(b: Body): void {
    const c = b.critter!;
    let guard = 0;
    while (!this.w.terrain.bodyBlocked(b.x, b.y + 1) && guard++ < 6) b.y += 1;
    b.vx = 0;
    b.vy = 0;
    b.done = true;
    c.x = Math.round(b.x);
    c.y = Math.round(b.y);
    b.x = c.x;
    b.y = c.y;
  }

  private offWorld(b: Body): boolean {
    if (b.y > this.w.waterY) {
      b.done = true;
      this.anim.splashes.push({ t: this.ms, x: Math.round(b.x) });
      return true;
    }
    if (b.x < -400 || b.x > WORLD_W + 400) {
      b.done = true;
      return true;
    }
    return false;
  }

  private critterAt(x: number, y: number, b: Body): boolean {
    return this.w.critters.some(
      (c) => c.alive && !(c.id === b.ignore && b.age < 0.25) && Math.hypot(c.x - x, c.y - y) < CRITTER_RADIUS + 2,
    );
  }

  private explode(b: Body): void {
    const spec = EXPLOSIVES[b.kind as Exclude<TrackKind, "critter">];
    b.done = true;
    const x = Math.round(b.x);
    const y = Math.round(b.y);
    const r = spec.r;
    this.w.terrain.carve(x, y, r);
    this.w.craters.push([x, y, r]);
    this.anim.explosions.push({ t: this.ms, x, y, r });

    for (const c of this.w.critters) {
      if (!c.alive) continue;
      const dx = c.x - x;
      const dy = c.y - y;
      const d = Math.hypot(dx, dy);
      const reach = r + CRITTER_RADIUS + 8;
      if (d >= reach) continue;
      const falloff = 1 - d / reach;
      this.hurt(c, Math.max(3, Math.round(spec.dmg * (0.35 + 0.65 * falloff))), c.ownerId);
      const push = 240 + 380 * falloff * (r / 40);
      const ux = d < 1 ? 0 : dx / d;
      const uy = d < 1 ? -1 : dy / d;
      this.launchCritter(c, ux * push, Math.min(uy * push, 0) - 160 * falloff - 60);
    }

    if (b.kind === "cluster") {
      for (let i = 0; i < 5; i++) {
        const spread = (i - 2) / 2;
        this.spawn("bomblet", x, y - 10, spread * 170 + b.vx * 0.1, -320 + Math.abs(spread) * 60 - (i % 2) * 50);
      }
    }
    this.dropUnsupported();
  }

  private hurt(c: SimCritter, amount: number, ownerHit: string | null): void {
    if (!c.alive || amount <= 0) return;
    c.hp -= amount;
    this.anim.damages.push({ t: this.ms, id: c.id, amount });
    if (ownerHit) this.damageTo[ownerHit] = (this.damageTo[ownerHit] ?? 0) + amount;
  }

  private kill(c: SimCritter, drowned: boolean, t: number): void {
    if (!c.alive) return;
    c.alive = false;
    c.hp = 0;
    this.anim.deaths.push({ t, id: c.id, drowned });
  }

  /** Critters whose ground was blown away start falling. */
  private dropUnsupported(): void {
    for (const c of this.w.critters) {
      if (!c.alive) continue;
      if (this.bodies.some((b) => b.critter === c && !b.done)) continue;
      if (!this.w.terrain.supported(c.x, c.y)) this.launchCritter(c, 0, 0);
    }
  }
}

export interface Shot {
  weapon: WeaponId;
  shooter: SimCritter;
  /** Radians, 0 = right, PI/2 = straight up. */
  angle: number;
  /** 0..1 */
  power: number;
}

export function simulateShot(world: SimWorld, shot: Shot): SimResult {
  const sim = new Simulation(world);
  const { shooter } = shot;
  const ux = Math.cos(shot.angle);
  const uy = -Math.sin(shot.angle);
  // Dynamite is too heavy to throw far.
  const maxSpeed = shot.weapon === "dynamite" ? DYNAMITE_SPEED : MAX_SPEED;
  const speed = maxSpeed * Math.max(0.05, Math.min(1, shot.power));
  const start = CRITTER_RADIUS + 6;
  sim.spawn(shot.weapon, shooter.x + ux * start, shooter.y + uy * start, ux * speed, uy * speed, { ignore: shooter.id });
  return sim.run();
}

/** A jump, or a critter that walked off a ledge. */
export function simulateHop(world: SimWorld, critter: SimCritter, vx: number, vy: number): SimResult {
  const sim = new Simulation(world);
  sim.launchCritter(critter, vx, vy);
  return sim.run();
}

/** Anything left hanging in mid-air (e.g. after the water rose) falls. */
export function simulateSettle(world: SimWorld): SimResult {
  return new Simulation(world).run();
}
