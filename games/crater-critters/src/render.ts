/**
 * Draws the battlefield on the TV with a 2D canvas, and plays back the
 * server's Anims (shots, hops, explosions) in time.
 */
import type { Anim } from "./sim";
import type { CCHostView, CritterView } from "./logic";
import { CRITTER_RADIUS, GRID_H, GRID_W, Terrain, WORLD_H, WORLD_W, type Crater } from "./world";

interface Playback {
  anim: Anim;
  /** performance.now() at the anim's t = 0. */
  start: number;
  sparked: Set<number>;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
}

const SKY_TOP = "#1b1440";
const SKY_BOTTOM = "#e8789a";

export class Renderer {
  private view: CCHostView | null = null;
  private terrain: Terrain | null = null;
  private seed = -1;
  private applied = 0;
  private terrainCanvas: HTMLCanvasElement;
  private terrainDirty = true;
  private backdrop: HTMLCanvasElement | null = null;
  private playback: Playback | null = null;
  private lastSeq = 0;
  private shown = new Map<string, { x: number; y: number }>();
  private particles: Particle[] = [];
  private lastFrame = 0;
  private clouds = Array.from({ length: 7 }, (_, i) => ({ x: (i * 210) % WORLD_W, y: 50 + ((i * 53) % 130), s: 0.6 + ((i * 37) % 50) / 50 }));

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.terrainCanvas = document.createElement("canvas");
    this.terrainCanvas.width = GRID_W;
    this.terrainCanvas.height = GRID_H;
  }

  /** True while a shot is being replayed. */
  get busy(): boolean {
    return this.playback !== null;
  }

  setView(view: CCHostView): void {
    this.view = view;
    if (view.anim && view.anim.seq !== this.lastSeq) {
      this.lastSeq = view.anim.seq;
      // Start part-way through if this TV joined (or reloaded) mid-shot.
      this.playback = { anim: view.anim, start: performance.now() - view.anim.ageMs, sparked: new Set() };
    }
    if (!view.anim && this.lastSeq === 0) this.lastSeq = -1;
  }

  draw(now: number): void {
    const view = this.view;
    const g = this.canvas.getContext("2d");
    if (!view || !g) return;
    const dt = this.lastFrame ? Math.min(0.05, (now - this.lastFrame) / 1000) : 0;
    this.lastFrame = now;

    let pb = this.playback;
    let t = pb ? now - pb.start : 0;
    if (pb && t > pb.anim.duration) {
      this.playback = pb = null;
      t = 0;
    }

    this.syncTerrain(view, pb, t);

    g.save();
    g.setTransform(this.canvas.width / WORLD_W, 0, 0, this.canvas.height / WORLD_H, 0, 0);

    // Screen shake from recent explosions.
    if (pb) {
      let shake = 0;
      for (const e of pb.anim.explosions) {
        const age = t - e.t;
        if (age >= 0 && age < 350) shake = Math.max(shake, (1 - age / 350) * e.r * 0.25);
      }
      if (shake > 0) g.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    }

    this.drawBackdrop(g, view, dt);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.terrainCanvas, 0, 0, WORLD_W, WORLD_H);
    g.imageSmoothingEnabled = true;

    this.drawCritters(g, view, pb, t);
    if (pb) this.drawAnimEffects(g, pb, t);
    else this.drawAim(g, view);
    this.drawParticles(g, dt);
    this.drawWater(g, view, now);
    g.restore();
  }

  /* ------------------------------ Terrain ------------------------------ */

  private syncTerrain(view: CCHostView, pb: Playback | null, t: number): void {
    const total = view.craters.length / 3;
    let visible = total;
    if (pb) visible = Math.min(total, pb.anim.craterStart + pb.anim.explosions.filter((e) => e.t <= t).length);
    if (!this.terrain || view.seed !== this.seed || visible < this.applied) {
      this.seed = view.seed;
      this.backdrop = null;
      const craters: Crater[] = [];
      for (let i = 0; i < visible; i++) craters.push([view.craters[i * 3]!, view.craters[i * 3 + 1]!, view.craters[i * 3 + 2]!]);
      this.terrain = Terrain.build(view.seed, craters);
      this.applied = visible;
      this.terrainDirty = true;
    }
    for (; this.applied < visible; this.applied++) {
      const i = this.applied * 3;
      this.terrain.carve(view.craters[i]!, view.craters[i + 1]!, view.craters[i + 2]!);
      this.terrainDirty = true;
    }
    if (this.terrainDirty) this.paintTerrain();
  }

  private paintTerrain(): void {
    this.terrainDirty = false;
    const t = this.terrain!;
    const g = this.terrainCanvas.getContext("2d")!;
    const img = g.createImageData(GRID_W, GRID_H);
    const d = img.data;
    for (let cx = 0; cx < GRID_W; cx++) {
      const top = t.topRow[cx]!;
      for (let cy = 0; cy < GRID_H; cy++) {
        const i = cy * GRID_W + cx;
        if (t.grid[i] !== 1) continue;
        const depth = cy - top + 1;
        const n = hash(cx, cy);
        let r: number, gg: number, b: number;
        if (depth <= 2) {
          [r, gg, b] = n > 0.5 ? [124, 226, 110] : [104, 206, 96];
        } else if (depth <= 4) {
          [r, gg, b] = [64, 150, 74];
        } else {
          // Dirt, darker the deeper it goes, with speckles and the odd pebble.
          const shade = Math.max(0.55, 1 - cy / GRID_H / 1.6);
          const speck = n > 0.93 ? 1.3 : n < 0.08 ? 0.8 : 1;
          r = 150 * shade * speck;
          gg = 96 * shade * speck;
          b = 70 * shade * speck;
          // Darker rim where dirt meets a cave wall.
          const leftAir = cx > 0 && t.grid[i - 1] !== 1;
          const rightAir = cx < GRID_W - 1 && t.grid[i + 1] !== 1;
          const belowAir = cy < GRID_H - 1 && t.grid[i + GRID_W] !== 1;
          const aboveAir = cy > 0 && t.grid[i - GRID_W] !== 1;
          if (leftAir || rightAir || belowAir || aboveAir) {
            r *= 0.6;
            gg *= 0.6;
            b *= 0.6;
          }
        }
        d[i * 4] = r;
        d[i * 4 + 1] = gg;
        d[i * 4 + 2] = b;
        d[i * 4 + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  }

  /* ---------------------------- Background ---------------------------- */

  private drawBackdrop(g: CanvasRenderingContext2D, view: CCHostView, dt: number): void {
    if (!this.backdrop) this.backdrop = makeBackdrop(this.seed);
    g.drawImage(this.backdrop, 0, 0);
    // Clouds drift with the wind.
    g.fillStyle = "rgba(255,255,255,0.13)";
    for (const c of this.clouds) {
      c.x += (view.wind * 60 + 6) * dt * c.s;
      if (c.x > WORLD_W + 150) c.x = -150;
      if (c.x < -150) c.x = WORLD_W + 150;
      cloud(g, c.x, c.y, c.s);
    }
  }

  private drawWater(g: CanvasRenderingContext2D, view: CCHostView, now: number): void {
    const s = now / 1000;
    const layers = [
      { off: 0, color: "rgba(40, 70, 160, 0.55)", amp: 5, speed: 1.2 },
      { off: 10, color: "rgba(28, 46, 120, 0.8)", amp: 4, speed: -0.9 },
    ];
    for (const l of layers) {
      g.fillStyle = l.color;
      g.beginPath();
      g.moveTo(0, WORLD_H);
      for (let x = 0; x <= WORLD_W; x += 20) {
        g.lineTo(x, view.waterY + l.off + Math.sin(x / 70 + s * l.speed) * l.amp);
      }
      g.lineTo(WORLD_W, WORLD_H);
      g.closePath();
      g.fill();
    }
  }

  /* ------------------------------ Critters ------------------------------ */

  private drawCritters(g: CanvasRenderingContext2D, view: CCHostView, pb: Playback | null, t: number): void {
    const colors = new Map(view.squads.map((s) => [s.playerId, s.color]));
    const activeId = view.turn?.critterId;
    for (const c of view.critters) {
      const pos = this.positionOf(c, pb, t);
      const death = pb?.anim.deaths.find((d) => d.id === c.id);
      const diedEarlier = !c.alive && !(death && death.t > t);
      if (diedEarlier) {
        if (!c.drowned && !(death && t - death.t < 300)) grave(g, pos.x, pos.y);
        continue;
      }
      let hp = c.hp;
      if (pb && pb.anim.hpBefore[c.id] !== undefined) {
        hp = pb.anim.hpBefore[c.id]! - pb.anim.damages.filter((d) => d.id === c.id && d.t <= t).reduce((s, d) => s + d.amount, 0);
      }
      const color = colors.get(c.ownerId) ?? "#fff";
      const active = c.id === activeId && !pb;
      critterSprite(g, pos.x, pos.y, color, c.facing, active ? Math.sin(performance.now() / 180) * 1.5 : 0);
      label(g, pos.x, pos.y - CRITTER_RADIUS - 8, c.name, Math.max(0, hp), color);
      if (active && view.turn) {
        const bob = Math.sin(performance.now() / 200) * 4;
        g.fillStyle = color;
        g.beginPath();
        const ay = pos.y - CRITTER_RADIUS - 44 + bob;
        g.moveTo(pos.x - 8, ay - 10);
        g.lineTo(pos.x + 8, ay - 10);
        g.lineTo(pos.x, ay);
        g.closePath();
        g.fill();
      }
    }
  }

  private positionOf(c: CritterView, pb: Playback | null, t: number): { x: number; y: number } {
    const track = pb?.anim.tracks.find((tr) => tr.id === c.id);
    let target = { x: c.x, y: c.y };
    if (track) target = sample(track.pts, t);
    let shown = this.shown.get(c.id);
    if (!shown || track) {
      shown = { ...target };
      this.shown.set(c.id, shown);
    } else {
      // Ease toward the server's position so walking looks smooth.
      shown.x += (target.x - shown.x) * 0.3;
      shown.y += (target.y - shown.y) * 0.3;
      if (Math.hypot(target.x - shown.x, target.y - shown.y) > 80) Object.assign(shown, target);
    }
    return shown;
  }

  /* -------------------------------- Aim -------------------------------- */

  private drawAim(g: CanvasRenderingContext2D, view: CCHostView): void {
    const turn = view.turn;
    if (!turn || turn.readyInMs > 0) return;
    const c = view.critters.find((c) => c.id === turn.critterId);
    if (!c) return;
    const pos = this.shown.get(c.id) ?? c;
    const ux = Math.cos(turn.angle);
    const uy = -Math.sin(turn.angle);
    const len = 24 + turn.power * 110;
    g.lineCap = "round";
    g.strokeStyle = "rgba(0,0,0,0.35)";
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(pos.x + ux * 16, pos.y + uy * 16);
    g.lineTo(pos.x + ux * len, pos.y + uy * len);
    g.stroke();
    const grad = g.createLinearGradient(pos.x, pos.y, pos.x + ux * len, pos.y + uy * len);
    grad.addColorStop(0, "#ffcc4d");
    grad.addColorStop(1, "#ff5d8f");
    g.strokeStyle = grad;
    g.lineWidth = 5;
    g.stroke();
    // Crosshair
    const cx = pos.x + ux * (len + 18);
    const cy = pos.y + uy * (len + 18);
    g.strokeStyle = "#fff";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, 8, 0, Math.PI * 2);
    g.moveTo(cx - 12, cy);
    g.lineTo(cx + 12, cy);
    g.moveTo(cx, cy - 12);
    g.lineTo(cx, cy + 12);
    g.stroke();
  }

  /* ----------------------------- Animation ----------------------------- */

  private drawAnimEffects(g: CanvasRenderingContext2D, pb: Playback, t: number): void {
    const { anim } = pb;
    for (const tr of anim.tracks) {
      if (tr.kind === "critter") continue;
      const first = tr.pts[0]!;
      const last = tr.pts[tr.pts.length - 3]!;
      if (t < first || t > last) continue;
      const p = sample(tr.pts, t);
      const q = sample(tr.pts, t - 30);
      const angle = Math.atan2(p.y - q.y, p.x - q.x);
      projectile(g, tr.kind, p.x, p.y, angle, t);
      if (tr.kind === "rocket" && Math.random() < 0.7) {
        this.particles.push({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 30, vy: -10, life: 0, max: 0.5, color: "rgba(220,220,230,0.6)", size: 5 });
      }
    }
    anim.explosions.forEach((e, i) => {
      const age = t - e.t;
      if (age < 0) return;
      if (!pb.sparked.has(i)) {
        pb.sparked.add(i);
        for (let k = 0; k < 26; k++) {
          const a = Math.random() * Math.PI * 2;
          const sp = 80 + Math.random() * 300;
          this.particles.push({
            x: e.x,
            y: e.y,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp - 120,
            life: 0,
            max: 0.6 + Math.random() * 0.6,
            color: k % 3 === 0 ? "#ffcc4d" : k % 3 === 1 ? "#8a5a3c" : "#ff7a3d",
            size: 3 + Math.random() * 4,
          });
        }
      }
      if (age > 450) return;
      const p = age / 450;
      g.fillStyle = `rgba(255, 220, 120, ${0.9 * (1 - p)})`;
      g.beginPath();
      g.arc(e.x, e.y, e.r * (0.5 + p * 0.8), 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = `rgba(255, 255, 255, ${1 - p})`;
      g.lineWidth = 4;
      g.beginPath();
      g.arc(e.x, e.y, e.r * (0.7 + p * 0.9), 0, Math.PI * 2);
      g.stroke();
    });
    anim.splashes.forEach((s, i) => {
      if (t < s.t || pb.sparked.has(1000 + i)) return;
      pb.sparked.add(1000 + i);
      for (let k = 0; k < 18; k++) {
        this.particles.push({
          x: s.x,
          y: this.view!.waterY,
          vx: (Math.random() - 0.5) * 160,
          vy: -150 - Math.random() * 220,
          life: 0,
          max: 0.9,
          color: "rgba(140, 190, 255, 0.9)",
          size: 3 + Math.random() * 3,
        });
      }
    });
    // Damage numbers float up from whoever got hit.
    g.font = "900 26px system-ui, sans-serif";
    g.textAlign = "center";
    for (const d of anim.damages) {
      const age = t - d.t;
      if (age < 0 || age > 1600) continue;
      const pos = this.shown.get(d.id);
      if (!pos) continue;
      const y = pos.y - 50 - age * 0.04;
      g.globalAlpha = Math.min(1, (1600 - age) / 400);
      g.lineWidth = 5;
      g.strokeStyle = "#14112a";
      g.strokeText(`-${d.amount}`, pos.x, y);
      g.fillStyle = "#ff5d8f";
      g.fillText(`-${d.amount}`, pos.x, y);
      g.globalAlpha = 1;
    }
  }

  private drawParticles(g: CanvasRenderingContext2D, dt: number): void {
    this.particles = this.particles.filter((p) => (p.life += dt) < p.max);
    for (const p of this.particles) {
      p.vy += 500 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      g.globalAlpha = 1 - p.life / p.max;
      g.fillStyle = p.color;
      g.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    g.globalAlpha = 1;
  }
}

/* ------------------------------ Sprites ------------------------------ */

function sample(pts: number[], t: number): { x: number; y: number } {
  const n = pts.length / 3;
  if (t <= pts[0]!) return { x: pts[1]!, y: pts[2]! };
  for (let i = 1; i < n; i++) {
    const t1 = pts[i * 3]!;
    if (t <= t1) {
      const t0 = pts[i * 3 - 3]!;
      const k = t1 === t0 ? 1 : (t - t0) / (t1 - t0);
      return {
        x: pts[i * 3 - 2]! + (pts[i * 3 + 1]! - pts[i * 3 - 2]!) * k,
        y: pts[i * 3 - 1]! + (pts[i * 3 + 2]! - pts[i * 3 - 1]!) * k,
      };
    }
  }
  return { x: pts[n * 3 - 2]!, y: pts[n * 3 - 1]! };
}

function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeBackdrop(seed: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = WORLD_W;
  c.height = WORLD_H;
  const g = c.getContext("2d")!;
  const sky = g.createLinearGradient(0, 0, 0, WORLD_H);
  sky.addColorStop(0, SKY_TOP);
  sky.addColorStop(0.55, "#6a3f8f");
  sky.addColorStop(1, SKY_BOTTOM);
  g.fillStyle = sky;
  g.fillRect(0, 0, WORLD_W, WORLD_H);
  // Stars
  g.fillStyle = "rgba(255,255,255,0.7)";
  for (let i = 0; i < 70; i++) {
    const x = hash(i, seed & 0xffff) * WORLD_W;
    const y = hash(seed & 0xffff, i) * 240;
    g.fillRect(x, y, 2, 2);
  }
  // Big moon
  g.fillStyle = "rgba(255, 236, 200, 0.85)";
  g.beginPath();
  g.arc(1010, 120, 48, 0, Math.PI * 2);
  g.fill();
  // Two layers of distant hills
  const hills = [
    { color: "rgba(60, 34, 96, 0.8)", base: 450, amp: 56, f: 0.005 },
    { color: "rgba(40, 24, 72, 0.9)", base: 510, amp: 40, f: 0.009 },
  ];
  hills.forEach((h, k) => {
    g.fillStyle = h.color;
    g.beginPath();
    g.moveTo(0, WORLD_H);
    for (let x = 0; x <= WORLD_W; x += 10) g.lineTo(x, h.base + Math.sin(x * h.f + seed + k) * h.amp + Math.sin(x * h.f * 3.1) * h.amp * 0.3);
    g.lineTo(WORLD_W, WORLD_H);
    g.fill();
  });
  return c;
}

function cloud(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  g.beginPath();
  g.ellipse(x, y, 70 * s, 18 * s, 0, 0, Math.PI * 2);
  g.ellipse(x - 30 * s, y - 10 * s, 34 * s, 18 * s, 0, 0, Math.PI * 2);
  g.ellipse(x + 25 * s, y - 14 * s, 40 * s, 22 * s, 0, 0, Math.PI * 2);
  g.fill();
}

/** A round, fuzzy critter with big eyes, a little tuft and a team-colored bandana. */
export function critterSprite(g: CanvasRenderingContext2D, x: number, y: number, color: string, facing: 1 | -1, squash: number): void {
  // Drawn at radius 11 and scaled to the physics size.
  const r = 11;
  g.save();
  g.translate(x, y);
  g.scale(CRITTER_RADIUS / r, CRITTER_RADIUS / r);
  // Feet
  g.fillStyle = "#3a2a1c";
  g.beginPath();
  g.ellipse(-5, r - 1, 5, 3, 0, 0, Math.PI * 2);
  g.ellipse(5, r - 1, 5, 3, 0, 0, Math.PI * 2);
  g.fill();
  // Body
  g.fillStyle = "#d9b38c";
  g.strokeStyle = "#3a2a1c";
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(0, -squash, r + squash * 0.3, r - squash * 0.5, 0, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  // Belly
  g.fillStyle = "#f3dcc0";
  g.beginPath();
  g.ellipse(facing * 2, 4, 6, 5, 0, 0, Math.PI * 2);
  g.fill();
  // Tuft
  g.strokeStyle = "#3a2a1c";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(-1, -r - squash + 1);
  g.quadraticCurveTo(2, -r - 7, 5, -r - 4);
  g.stroke();
  // Bandana
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(0, -5 - squash, r + 0.5, 3.5, 0, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.moveTo(-facing * (r - 1), -6 - squash);
  g.lineTo(-facing * (r + 7), -10 - squash);
  g.lineTo(-facing * (r + 6), -2 - squash);
  g.closePath();
  g.fill();
  // Eyes
  for (const ex of [1, 7]) {
    g.fillStyle = "#fff";
    g.beginPath();
    g.ellipse(facing * ex, -1 - squash, 3.2, 3.8, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#14112a";
    g.beginPath();
    g.arc(facing * (ex + 1.2), -0.5 - squash, 1.7, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function label(g: CanvasRenderingContext2D, x: number, y: number, name: string, hp: number, color: string): void {
  g.textAlign = "center";
  g.lineJoin = "round";
  g.font = "800 15px system-ui, sans-serif";
  g.lineWidth = 4;
  g.strokeStyle = "#14112a";
  g.strokeText(name, x, y - 16);
  g.fillStyle = "#f4f1ff";
  g.fillText(name, x, y - 16);
  g.font = "900 17px system-ui, sans-serif";
  g.strokeText(String(Math.round(hp)), x, y);
  g.fillStyle = color;
  g.fillText(String(Math.round(hp)), x, y);
}

function grave(g: CanvasRenderingContext2D, x: number, y: number): void {
  g.fillStyle = "#9a93b8";
  g.strokeStyle = "#3b3560";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(x - 8, y + CRITTER_RADIUS);
  g.lineTo(x - 8, y - 4);
  g.arc(x, y - 4, 8, Math.PI, 0);
  g.lineTo(x + 8, y + CRITTER_RADIUS);
  g.closePath();
  g.fill();
  g.stroke();
  g.strokeStyle = "#3b3560";
  g.beginPath();
  g.moveTo(x, y - 6);
  g.lineTo(x, y + 4);
  g.moveTo(x - 4, y - 2);
  g.lineTo(x + 4, y - 2);
  g.stroke();
}

function projectile(g: CanvasRenderingContext2D, kind: string, x: number, y: number, angle: number, t: number): void {
  g.save();
  g.translate(x, y);
  switch (kind) {
    case "rocket":
      g.rotate(angle);
      g.fillStyle = "#e8e4f8";
      g.strokeStyle = "#14112a";
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(12, 0);
      g.lineTo(4, -5);
      g.lineTo(-10, -5);
      g.lineTo(-10, 5);
      g.lineTo(4, 5);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = "#ff5d8f";
      g.fillRect(-12, -7, 4, 14);
      g.fillStyle = Math.floor(t / 50) % 2 ? "#ffcc4d" : "#ff7a3d";
      g.beginPath();
      g.moveTo(-12, -3);
      g.lineTo(-22, 0);
      g.lineTo(-12, 3);
      g.fill();
      break;
    case "grenade":
      g.rotate(t / 120);
      g.fillStyle = "#4f8a4a";
      g.strokeStyle = "#14112a";
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 7, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = "#c9c4d8";
      g.fillRect(-2, -11, 4, 5);
      break;
    case "cluster":
      g.rotate(t / 150);
      g.fillStyle = "#2b2540";
      g.strokeStyle = "#ffcc4d";
      g.lineWidth = 2;
      g.beginPath();
      g.arc(0, 0, 8, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = "#ffcc4d";
      for (let i = 0; i < 4; i++) g.fillRect(Math.cos((i * Math.PI) / 2) * 4 - 1, Math.sin((i * Math.PI) / 2) * 4 - 1, 2, 2);
      break;
    case "bomblet":
      g.fillStyle = "#ffcc4d";
      g.strokeStyle = "#14112a";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(0, 0, 4, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      break;
    case "dynamite":
      g.rotate(Math.sin(t / 90) * 0.3);
      g.fillStyle = "#e0413c";
      g.strokeStyle = "#14112a";
      g.lineWidth = 2;
      g.fillRect(-5, -12, 10, 22);
      g.strokeRect(-5, -12, 10, 22);
      g.strokeStyle = "#c9c4d8";
      g.beginPath();
      g.moveTo(0, -12);
      g.quadraticCurveTo(4, -18, 2, -21);
      g.stroke();
      if (Math.floor(t / 70) % 2) {
        g.fillStyle = "#ffcc4d";
        g.beginPath();
        g.arc(2, -22, 3, 0, Math.PI * 2);
        g.fill();
      }
      break;
  }
  g.restore();
}
