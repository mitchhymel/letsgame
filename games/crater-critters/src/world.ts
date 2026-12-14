/**
 * Shared by the server (physics) and the TV (drawing): world size, the
 * destructible terrain, and the weapon list. No DOM or Node imports.
 *
 * The terrain is never sent over the network. Both sides rebuild it from a
 * seed plus the list of craters blown into it, which is a few hundred bytes
 * instead of a 90k-cell bitmap.
 */

export const WORLD_W = 1280;
export const WORLD_H = 720;
/** Terrain resolution: one cell is CELL x CELL world units. */
export const CELL = 4;
export const GRID_W = WORLD_W / CELL;
export const GRID_H = WORLD_H / CELL;
export const START_WATER_Y = 672;
export const CRITTER_RADIUS = 12;
export const MAX_HP = 100;

/** A circle blown out of the terrain: [x, y, radius], rounded to whole units. */
export type Crater = [number, number, number];

export type WeaponId = "rocket" | "grenade" | "cluster" | "dynamite";

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  blurb: string;
  /** Uses per player per game; null means unlimited. */
  ammo: number | null;
}

export const WEAPONS: readonly WeaponSpec[] = [
  { id: "rocket", name: "Rocket", blurb: "Blows up on impact. The wind pushes it.", ammo: null },
  { id: "grenade", name: "Grenade", blurb: "Bounces, then goes off after 3 seconds.", ammo: null },
  { id: "cluster", name: "Cluster Bomb", blurb: "Bursts into five bomblets on impact.", ammo: 2 },
  { id: "dynamite", name: "Dynamite", blurb: "Too heavy to throw far. Huge blast after 3 seconds.", ammo: 1 },
];

export function weaponSpec(id: WeaponId): WeaponSpec {
  return WEAPONS.find((w) => w.id === id)!;
}

/** Team colors, by seat. */
export const TEAM_COLORS = ["#ff5d8f", "#4dc3ff", "#ffcc4d", "#7cf29c", "#c08bff", "#ff9a3d", "#3dffe0", "#f4f1ff"] as const;

/** Small deterministic PRNG (mulberry32) so the server and TV build the same map from a seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Terrain {
  /** 1 = dirt, 0 = air. Row-major, GRID_W x GRID_H. */
  readonly grid = new Uint8Array(GRID_W * GRID_H);
  /** The untouched surface row of each column, so only the original top grows grass. */
  readonly topRow = new Int16Array(GRID_W);

  /** Rolling hills that slope into the sea at both ends, with a few caves. */
  static generate(seed: number): Terrain {
    const t = new Terrain();
    const rand = seededRandom(seed);
    const waves = [
      { amp: 55 + rand() * 40, freq: 0.003 + rand() * 0.002, phase: rand() * Math.PI * 2 },
      { amp: 24 + rand() * 24, freq: 0.0075 + rand() * 0.005, phase: rand() * Math.PI * 2 },
      { amp: 6 + rand() * 8, freq: 0.025 + rand() * 0.012, phase: rand() * Math.PI * 2 },
    ];
    const base = 400 + rand() * 50;
    const shore = 140;
    for (let cx = 0; cx < GRID_W; cx++) {
      const x = cx * CELL + CELL / 2;
      let h = base;
      for (const w of waves) h += w.amp * Math.sin(x * w.freq + w.phase);
      const edge = Math.min(x, WORLD_W - x);
      if (edge < shore) h += ((shore - edge) / shore) ** 2 * 420;
      h = Math.max(210, h);
      const top = Math.ceil(h / CELL);
      t.topRow[cx] = top;
      for (let cy = Math.max(0, top); cy < GRID_H; cy++) t.grid[cy * GRID_W + cx] = 1;
    }
    // A few caves and bites so the map isn't just a heightmap.
    const caves = 3 + Math.floor(rand() * 3);
    for (let i = 0; i < caves; i++) {
      const x = 200 + rand() * (WORLD_W - 400);
      const y = t.surfaceY(x) + 45 + rand() * 100;
      t.carve(x, y, 22 + rand() * 28);
    }
    return t;
  }

  /** Rebuild a map from its seed plus every crater since. */
  static build(seed: number, craters: readonly Crater[]): Terrain {
    const t = Terrain.generate(seed);
    for (const [x, y, r] of craters) t.carve(x, y, r);
    return t;
  }

  solid(x: number, y: number): boolean {
    const cx = Math.floor(x / CELL);
    const cy = Math.floor(y / CELL);
    if (cx < 0 || cx >= GRID_W || cy < 0 || cy >= GRID_H) return false;
    return this.grid[cy * GRID_W + cx] === 1;
  }

  carve(x: number, y: number, r: number): void {
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor((x - r) / CELL));
    const x1 = Math.min(GRID_W - 1, Math.floor((x + r) / CELL));
    const y0 = Math.max(0, Math.floor((y - r) / CELL));
    const y1 = Math.min(GRID_H - 1, Math.floor((y + r) / CELL));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const dx = cx * CELL + CELL / 2 - x;
        const dy = cy * CELL + CELL / 2 - y;
        if (dx * dx + dy * dy <= r2) this.grid[cy * GRID_W + cx] = 0;
      }
    }
  }

  /** Highest solid point in a column, or WORLD_H if the column is empty. */
  surfaceY(x: number): number {
    const cx = Math.floor(x / CELL);
    if (cx < 0 || cx >= GRID_W) return WORLD_H;
    for (let cy = 0; cy < GRID_H; cy++) if (this.grid[cy * GRID_W + cx] === 1) return cy * CELL;
    return WORLD_H;
  }

  /** Would a critter centred here overlap the ground? */
  bodyBlocked(x: number, y: number): boolean {
    const r = CRITTER_RADIUS - 2;
    if (this.solid(x, y)) return true;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      if (this.solid(x + Math.cos(a) * r, y + Math.sin(a) * r)) return true;
    }
    return false;
  }

  /** Standing on something: moving down 2 units would hit the ground. */
  supported(x: number, y: number): boolean {
    return this.bodyBlocked(x, y + 2);
  }
}
