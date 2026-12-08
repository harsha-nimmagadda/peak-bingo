import {
  COLS,
  FLOOR_H,
  FLOOR_SPACING,
  TILE,
  TOTAL_FLOORS,
  WORLD_W,
  type CellKind,
  type WorldView,
} from '../sim/types';
import { drawPixelText } from './font';
import { drawIcon } from './icons';
import { SpriteBank } from './sprites';
import { TileAtlas, type Biome } from './tiles';
import { PLAYER_COLORS, type FrameInfo, type RendererApi } from './types';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  size: number;
  color: string;
  age: number;
  life: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  age: number;
  life: number;
}

interface SnowFlake {
  x: number;
  y: number;
  speed: number;
  drift: number;
  size: 1 | 2;
  alpha: number;
}

interface SkyColors {
  top: [number, number, number];
  mid: [number, number, number];
  bot: [number, number, number];
  mtnFar: [number, number, number];
  mtnMid: [number, number, number];
  mtnNear: [number, number, number];
}

const SKY_BIOMES: readonly SkyColors[] = [
  // 0: Foothills
  {
    top: [54, 118, 189],
    mid: [108, 173, 224],
    bot: [184, 224, 242],
    mtnFar: [118, 152, 184],
    mtnMid: [86, 114, 145],
    mtnNear: [58, 79, 105],
  },
  // 1: Pine
  {
    top: [39, 92, 156],
    mid: [76, 138, 184],
    bot: [145, 198, 214],
    mtnFar: [88, 126, 145],
    mtnMid: [58, 92, 107],
    mtnNear: [38, 64, 74],
  },
  // 2: Glacier
  {
    top: [22, 42, 87],
    mid: [43, 86, 138],
    bot: [102, 160, 199],
    mtnFar: [74, 112, 148],
    mtnMid: [49, 79, 112],
    mtnNear: [31, 52, 79],
  },
  // 3: Crystal caves
  {
    top: [26, 20, 61],
    mid: [50, 44, 102],
    bot: [68, 107, 138],
    mtnFar: [64, 62, 107],
    mtnMid: [44, 41, 79],
    mtnNear: [28, 25, 54],
  },
  // 4: Summit storm
  {
    top: [20, 24, 36],
    mid: [39, 46, 64],
    bot: [69, 82, 105],
    mtnFar: [50, 58, 77],
    mtnMid: [35, 41, 56],
    mtnNear: [23, 27, 38],
  },
];

const MAX_PARTICLES = 300;
const SNOW_POOL_SIZE = 100;
const RULER_W = 22;

export class Renderer implements RendererApi {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly fogCanvas: HTMLCanvasElement;
  private readonly fogCtx: CanvasRenderingContext2D;
  private readonly tiles: TileAtlas;
  private readonly sprites: SpriteBank;

  private _viewH = 240;
  private scale = 1;
  private lastTime = -1;
  private prevGrounded = true;
  private randState = 0x9e3779b9;

  private readonly particles: Particle[] = [];
  private readonly texts: FloatingText[] = [];
  private readonly snowPool: SnowFlake[] = [];
  private readonly shatteredIcicles = new Set<number>();

  private shakePower = 0;
  private shakeTime = 0;
  private flashColor = '#ffffff';
  private flashAlpha = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;

    this.fogCanvas = document.createElement('canvas');
    const fogCtx = this.fogCanvas.getContext('2d');
    if (!fogCtx) throw new Error('Could not initialize fog canvas context');
    this.fogCtx = fogCtx;

    this.tiles = new TileAtlas();
    this.sprites = new SpriteBank();

    for (let i = 0; i < SNOW_POOL_SIZE; i++) {
      this.snowPool.push({
        x: this.nextRand() * WORLD_W,
        y: this.nextRand() * 600,
        speed: 0.75 + this.nextRand() * 0.65,
        drift: 0.6 + this.nextRand() * 0.8,
        size: this.nextRand() > 0.72 ? 2 : 1,
        alpha: 0.45 + this.nextRand() * 0.45,
      });
    }

    this.applySize(WORLD_W, 240, 1);
  }

  get viewH(): number {
    return this._viewH;
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    const safeW = cssW > 0 ? cssW : WORLD_W;
    const safeH = cssH > 0 ? cssH : 240;
    const safeDpr = dpr > 0 ? dpr : 1;
    this.applySize(safeW, safeH, safeDpr);
  }

  private applySize(cssW: number, cssH: number, dpr: number): void {
    const rawH = Math.round((WORLD_W * cssH) / cssW);
    this._viewH = clamp(rawH, 240, 720);
    this.scale = Math.max(1, Math.floor((cssW * dpr) / WORLD_W));

    this.canvas.width = WORLD_W * this.scale;
    this.canvas.height = this._viewH * this.scale;
    this.ctx.imageSmoothingEnabled = false;

    this.fogCanvas.width = WORLD_W;
    this.fogCanvas.height = this._viewH;
    this.fogCtx.imageSmoothingEnabled = false;
  }

  draw(frame: FrameInfo): void {
    const { world, time } = frame;
    const dt =
      this.lastTime < 0 || time < this.lastTime
        ? 1 / 60
        : Math.min(0.05, time - this.lastTime);
    this.lastTime = time;

    this.stepEffects(frame, dt);

    const ctx = this.ctx;
    const shakeAmp = this.shakeTime > 0 ? this.shakePower * 1.4 * (this.shakeTime / 0.22) : 0;
    const shakeX = shakeAmp > 0 ? Math.round(Math.sin(time * 130) * shakeAmp) : 0;
    const shakeY = shakeAmp > 0 ? Math.round(Math.cos(time * 170) * shakeAmp) : 0;

    ctx.setTransform(this.scale, 0, 0, this.scale, shakeX * this.scale, shakeY * this.scale);
    ctx.imageSmoothingEnabled = false;
    // Never show below the base of the mountain, whatever the view height.
    const inset = frame.bottomInset ?? 0;
    const camY = Math.max(world.cameraY - inset / 2, this._viewH / 2 - 8 - inset);

    const baseY = Math.round(this._viewH / 2 + camY);
    const toScreenY = (wy: number): number => baseY - Math.round(wy);
    const yBottom = camY - this._viewH / 2 - TILE * 2;
    const yTop = camY + this._viewH / 2 + TILE * 2;
    const biomePos = clamp((camY - TILE) / (FLOOR_H * 20), 0, 4);

    // 1. Sky gradient + aurora + storm clouds
    this.drawSky(ctx, biomePos, time);

    // 2. Parallax mountain silhouettes (3 layers)
    this.drawMountains(ctx, camY, biomePos);

    // 3. Ambient falling snow
    this.drawAmbientSnow(ctx, biomePos, dt);

    // 4. Tile grid (visible rows only)
    this.drawTiles(ctx, world, yBottom, yTop, toScreenY, time);
    // Bedrock below the base of the mountain (visible when the camera is shifted up for touch controls).
    const groundSy = toScreenY(0);
    if (groundSy < this._viewH) {
      ctx.fillStyle = '#2a2433';
      ctx.fillRect(0, groundSy, WORLD_W, this._viewH - groundSy);
    }

    // 5. Camp flags & summit flag
    this.drawFlags(ctx, world, yBottom, yTop, toScreenY, time);

    // 6. Moving clouds
    for (const cloud of world.cloudsIn(yBottom, yTop)) {
      drawCloud(ctx, Math.round(cloud.x), toScreenY(cloud.y), Math.round(cloud.w));
    }

    // 7. Pickups (bobbing)
    for (const pickup of world.pickupsIn(yBottom, yTop)) {
      if (pickup.taken) continue;
      const bob = Math.round(Math.sin(time * 4.5 + pickup.id * 1.7) * 2);
      this.sprites.drawPickup(ctx, pickup.kind, pickup.x, toScreenY(pickup.y) - 2 + bob, time, pickup.id);
    }

    // 8. Icicles (shake jitter, fall, shatter)
    for (const ic of world.iciclesIn(yBottom, yTop)) {
      if (ic.state === 'shatter') {
        if (!this.shatteredIcicles.has(ic.id)) {
          this.shatteredIcicles.add(ic.id);
          this.spawnBurst(ic.x, ic.y + 6, '#9cf0ff', 7);
          if (this.shatteredIcicles.size > 128) this.shatteredIcicles.clear();
        }
        continue;
      }
      const jitterX = ic.state === 'shake' ? Math.round(Math.sin(time * 55 + ic.id * 3) * 1.5) : 0;
      this.sprites.drawIcicle(ctx, ic.x + jitterX, toScreenY(ic.y));
    }

    // 9. Enemies
    for (const enemy of world.enemiesIn(yBottom, yTop)) {
      this.sprites.drawEnemy(
        ctx,
        enemy.kind,
        enemy.animT,
        enemy.facing,
        enemy.alive,
        enemy.scale,
        enemy.x,
        toScreenY(enemy.y),
      );
    }

    // 10. Ghost silhouettes
    for (const ghost of frame.ghosts) {
      const ghostWY = (ghost.floor * FLOOR_SPACING + 1) * TILE;
      if (ghostWY < yBottom - 24 || ghostWY > yTop + 24) continue;
      const gx = WORLD_W - RULER_W - 10 - (ghost.seat % 3) * 8;
      const gy = toScreenY(ghostWY);
      ctx.save();
      ctx.globalAlpha = 0.45;
      this.sprites.drawPlayer(ctx, ghost.color, 'idle', time + ghost.seat * 0.4, -1, gx, gy);
      ctx.restore();
    }

    // 11. Player
    const player = world.player;
    const blinkDim = player.invulnMs > 0 && (Math.floor(time * 16) & 1) === 0;
    if (blinkDim) {
      ctx.save();
      ctx.globalAlpha = 0.25;
    }
    this.sprites.drawPlayer(ctx, frame.color, player.anim, player.animT, player.facing, player.x, toScreenY(player.y));
    if (blinkDim) ctx.restore();

    // 12. Particles & floating texts
    this.drawParticlesAndTexts(ctx, toScreenY);

    // 13. Screen-space overlays (curses, altitude ruler, flash)
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    this.drawCurses(ctx, frame, toScreenY);
    this.drawAltitudeRuler(ctx, frame);

    if (this.flashAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = this.flashAlpha;
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(0, 0, WORLD_W, this._viewH);
      ctx.restore();
    }
  }

  private stepEffects(frame: FrameInfo, dt: number): void {
    const { world } = frame;

    // Drain broken cells every frame
    const broken = world.takeBroken();
    for (let i = 0; i < broken.length; i++) {
      const [col, row, kind] = broken[i];
      this.spawnDebris((col + 0.5) * TILE, (row + 0.5) * TILE, kind);
    }

    // Landing snow puffs
    if (!this.prevGrounded && world.player.grounded) {
      this.spawnLandingPuffs(world.player.x, world.player.y);
    }
    this.prevGrounded = world.player.grounded;

    // Process FxRequests
    for (let i = 0; i < frame.fx.length; i++) {
      const fx = frame.fx[i];
      switch (fx.k) {
        case 'shake':
          this.shakePower = Math.max(this.shakePower, clamp(fx.power, 1, 5));
          this.shakeTime = Math.max(this.shakeTime, 0.22);
          break;
        case 'flash':
          this.flashColor = fx.color;
          this.flashAlpha = 0.45;
          break;
        case 'burst':
          this.spawnBurst(fx.x, fx.y, fx.color, fx.n);
          break;
        case 'text':
          this.texts.push({ x: fx.x, y: fx.y, text: fx.text, color: fx.color, age: 0, life: 0.9 });
          if (this.texts.length > 32) this.texts.shift();
          break;
      }
    }

    // Decay shake & flash
    if (this.shakeTime > 0) this.shakeTime = Math.max(0, this.shakeTime - dt);
    if (this.flashAlpha > 0) this.flashAlpha = Math.max(0, this.flashAlpha - dt * 2.5);

    // Step particles
    let write = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      p.vy -= p.gravity * dt;
      if (p.drag > 0) {
        const damp = Math.max(0, 1 - p.drag * dt);
        p.vx *= damp;
        p.vy *= damp;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      this.particles[write++] = p;
    }
    this.particles.length = write;

    // Step floating texts
    let tw = 0;
    for (let i = 0; i < this.texts.length; i++) {
      const t = this.texts[i];
      t.age += dt;
      if (t.age >= t.life) continue;
      t.y += 24 * dt;
      this.texts[tw++] = t;
    }
    this.texts.length = tw;
  }

  private pushParticle(p: Particle): void {
    if (this.particles.length >= MAX_PARTICLES) {
      this.particles.shift();
    }
    this.particles.push(p);
  }

  private spawnDebris(wx: number, wy: number, kind: CellKind): void {
    const colors =
      kind === 'slush'
        ? ['#b9cadb', '#879cb0', '#eef7ff']
        : ['#d8fcff', '#86e2f2', '#ffffff', '#47acc4'];
    const count = 8;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (this.nextRand() - 0.5) * 0.5;
      const speed = 35 + this.nextRand() * 65;
      this.pushParticle({
        x: wx + (this.nextRand() - 0.5) * 10,
        y: wy + (this.nextRand() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed * 0.7 + 45,
        gravity: 340,
        drag: 0,
        size: this.nextRand() > 0.45 ? 3 : 2,
        color: colors[i % colors.length],
        age: 0,
        life: 0.45 + this.nextRand() * 0.3,
      });
    }
  }

  private spawnLandingPuffs(wx: number, wy: number): void {
    for (let i = 0; i < 6; i++) {
      const dir = i < 3 ? -1 : 1;
      this.pushParticle({
        x: wx + dir * (2 + this.nextRand() * 4),
        y: wy + 1,
        vx: dir * (18 + this.nextRand() * 28),
        vy: 10 + this.nextRand() * 18,
        gravity: 30,
        drag: 4,
        size: this.nextRand() > 0.5 ? 3 : 2,
        color: i % 2 === 0 ? '#f4fbff' : '#bddcf0',
        age: 0,
        life: 0.25 + this.nextRand() * 0.14,
      });
    }
  }

  private spawnBurst(wx: number, wy: number, color: string, count: number): void {
    const n = Math.min(28, Math.max(1, count));
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2 + (this.nextRand() - 0.5) * 0.4;
      const speed = 30 + this.nextRand() * 75;
      this.pushParticle({
        x: wx,
        y: wy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed + 35,
        gravity: 240,
        drag: 1,
        size: this.nextRand() > 0.5 ? 2 : 3,
        color,
        age: 0,
        life: 0.35 + this.nextRand() * 0.3,
      });
    }
  }

  private drawSky(ctx: CanvasRenderingContext2D, biomePos: number, time: number): void {
    const b0 = Math.floor(biomePos);
    const b1 = Math.min(4, b0 + 1);
    const t = biomePos - b0;
    const s0 = SKY_BIOMES[b0];
    const s1 = SKY_BIOMES[b1];

    const topRgb = lerpRgb(s0.top, s1.top, t);
    const midRgb = lerpRgb(s0.mid, s1.mid, t);
    const botRgb = lerpRgb(s0.bot, s1.bot, t);

    // Stepped 4px horizontal bands for crisp retro sky gradient (overscanned for shake)
    const bandH = 4;
    for (let y = -8; y < this._viewH + 8; y += bandH) {
      const u = clamp(y / this._viewH, 0, 1);
      const rgb = u < 0.5 ? lerpRgb(topRgb, midRgb, u * 2) : lerpRgb(midRgb, botRgb, (u - 0.5) * 2);
      ctx.fillStyle = rgbCss(rgb);
      ctx.fillRect(-8, y, WORLD_W + 16, bandH);
    }

    // Aurora ribbons in glacier (2) and crystal (3)
    const auroraStrength = clamp(1 - Math.abs(biomePos - 2.5) / 1.1, 0, 1);
    if (auroraStrength > 0.02) {
      ctx.save();
      for (let ribbon = 0; ribbon < 2; ribbon++) {
        ctx.fillStyle = ribbon === 0 ? '#4df5be' : '#b46eff';
        const baseRibbonY = 26 + ribbon * 22;
        for (let x = 0; x < WORLD_W; x += 4) {
          const wave = Math.sin(x * 0.035 + time * (0.9 + ribbon * 0.4) + ribbon * 2.1) * 10;
          const shimmer = 0.5 + 0.5 * Math.sin(x * 0.07 - time * 1.5 + ribbon);
          ctx.globalAlpha = auroraStrength * (0.14 + shimmer * 0.18);
          const ry = Math.round(baseRibbonY + wave);
          ctx.fillRect(x, ry, 4, 14 + Math.round(shimmer * 8));
        }
      }
      ctx.restore();
    }

    // Storm clouds at summit (4)
    const stormStrength = clamp((biomePos - 3.15) / 0.85, 0, 1);
    if (stormStrength > 0.02) {
      ctx.save();
      const lightning = Math.pow(Math.max(0, Math.sin(time * 2.3) * Math.sin(time * 5.7)), 14);
      if (lightning > 0.1) {
        ctx.globalAlpha = stormStrength * lightning * 0.25;
        ctx.fillStyle = '#c8dcff';
        ctx.fillRect(-8, -8, WORLD_W + 16, this._viewH + 16);
      }

      for (let layer = 0; layer < 2; layer++) {
        ctx.globalAlpha = stormStrength * (layer === 0 ? 0.55 : 0.4);
        ctx.fillStyle = layer === 0 ? '#181c29' : '#262d40';
        const speed = layer === 0 ? 18 : 30;
        const shift = (time * speed) % WORLD_W;
        for (let x = -32; x < WORLD_W + 32; x += 28) {
          const cx = Math.round(((x - shift + WORLD_W * 2) % (WORLD_W + 48)) - 24);
          const cy = layer * 18;
          ctx.fillRect(cx, cy - 4, 34, 16);
          ctx.fillRect(cx + 6, cy + 12, 22, 6);
        }
      }
      ctx.restore();
    }
  }

  private drawMountains(ctx: CanvasRenderingContext2D, cameraY: number, biomePos: number): void {
    const b0 = Math.floor(biomePos);
    const b1 = Math.min(4, b0 + 1);
    const t = biomePos - b0;
    const s0 = SKY_BIOMES[b0];
    const s1 = SKY_BIOMES[b1];

    const layers: readonly {
      color: [number, number, number];
      parallax: number;
      baseRatio: number;
      amp: number;
      freq: number;
      phase: number;
      snowCap: boolean;
    }[] = [
      { color: lerpRgb(s0.mtnFar, s1.mtnFar, t), parallax: 0.03, baseRatio: 0.44, amp: 36, freq: 0.03, phase: 0.4, snowCap: true },
      { color: lerpRgb(s0.mtnMid, s1.mtnMid, t), parallax: 0.07, baseRatio: 0.58, amp: 30, freq: 0.045, phase: 2.1, snowCap: false },
      { color: lerpRgb(s0.mtnNear, s1.mtnNear, t), parallax: 0.13, baseRatio: 0.72, amp: 24, freq: 0.06, phase: 4.0, snowCap: false },
    ];

    const colW = 4;
    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      const baseTop = this._viewH * layer.baseRatio + ((cameraY * layer.parallax) % 48);
      ctx.fillStyle = rgbCss(layer.color);

      for (let x = -4; x < WORLD_W + 4; x += colW) {
        const ridge =
          Math.abs(Math.sin(x * layer.freq + layer.phase)) * layer.amp +
          Math.sin(x * layer.freq * 2.3 + layer.phase * 1.7) * (layer.amp * 0.28);
        const topY = Math.round(baseTop - ridge);
        ctx.fillRect(x, topY, colW, this._viewH - topY + 8);

        if (layer.snowCap && ridge > layer.amp * 0.78) {
          ctx.fillStyle = '#d9eefc';
          ctx.fillRect(x, topY, colW, 3);
          ctx.fillStyle = rgbCss(layer.color);
        }
      }
    }
  }

  private drawAmbientSnow(ctx: CanvasRenderingContext2D, biomePos: number, dt: number): void {
    const activeCount = Math.min(SNOW_POOL_SIZE, Math.round(22 + biomePos * 18));
    const fallRate = 28 + biomePos * 12;
    const windRate = 8 + biomePos * biomePos * 4;

    ctx.fillStyle = '#eef8ff';
    for (let i = 0; i < activeCount; i++) {
      const flake = this.snowPool[i];
      flake.y = (flake.y + flake.speed * fallRate * dt) % this._viewH;
      flake.x = (flake.x - flake.drift * windRate * dt + WORLD_W) % WORLD_W;

      ctx.globalAlpha = flake.alpha;
      ctx.fillRect(Math.round(flake.x), Math.round(flake.y), flake.size, flake.size);
    }
    ctx.globalAlpha = 1;
  }

  private drawTiles(
    ctx: CanvasRenderingContext2D,
    world: WorldView,
    yBottom: number,
    yTop: number,
    toScreenY: (wy: number) => number,
    time: number,
  ): void {
    const rowMin = Math.max(0, Math.floor(yBottom / TILE));
    const rowMax = Math.min(TOTAL_FLOORS * FLOOR_SPACING + 4, Math.ceil(yTop / TILE));
    const convFrame = Math.floor(time * 12) & 3;

    for (let row = rowMin; row <= rowMax; row++) {
      const floorNum = clamp(Math.floor(row / FLOOR_SPACING), 0, TOTAL_FLOORS);
      const biome: Biome = world.floorInfo(floorNum).biome;
      const dy = toScreenY((row + 1) * TILE);

      for (let col = 0; col < COLS; col++) {
        const kind = world.cell(col, row);
        if (kind === 'empty') continue;
        const snowOnTop = world.cell(col, row + 1) === 'empty';
        this.tiles.drawTile(ctx, kind, biome, col * TILE, dy, convFrame, snowOnTop);
      }
    }
  }

  private drawFlags(
    ctx: CanvasRenderingContext2D,
    world: WorldView,
    yBottom: number,
    yTop: number,
    toScreenY: (wy: number) => number,
    time: number,
  ): void {
    const nMin = Math.max(0, Math.floor((yBottom - TILE * 2) / FLOOR_H));
    const nMax = Math.min(TOTAL_FLOORS, Math.ceil(yTop / FLOOR_H));

    for (let n = nMin; n <= nMax; n++) {
      const info = world.floorInfo(n);
      const floorTopY = (n * FLOOR_SPACING + 1) * TILE;
      const baseScreenY = toScreenY(floorTopY);

      if (n === TOTAL_FLOORS) {
        const flagCol = findSummitFlagCol(world);
        drawSummitFlag(ctx, flagCol * TILE + 8, baseScreenY, time);
      } else if (info.camp) {
        drawCampFlag(ctx, TILE + 8, baseScreenY, time);
      }
    }
  }

  private drawParticlesAndTexts(ctx: CanvasRenderingContext2D, toScreenY: (wy: number) => number): void {
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const alpha = clamp(1 - p.age / p.life, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x - p.size / 2), toScreenY(p.y) - Math.round(p.size / 2), p.size, p.size);
    }

    for (let i = 0; i < this.texts.length; i++) {
      const ft = this.texts[i];
      const alpha = clamp(1 - Math.max(0, ft.age - 0.35) / (ft.life - 0.35), 0, 1);
      ctx.globalAlpha = alpha;
      drawPixelText(ctx, ft.text, Math.round(ft.x), toScreenY(ft.y), ft.color, 1, 'center', '#121622');
    }
    ctx.globalAlpha = 1;
  }

  private drawCurses(
    ctx: CanvasRenderingContext2D,
    frame: FrameInfo,
    toScreenY: (wy: number) => number,
  ): void {
    const curses = frame.curses;
    if (!curses.length) return;
    const p = worldPlayer(frame);
    const px = Math.round(p.x);
    const pyFeet = toScreenY(p.y);
    const pyCenter = toScreenY(p.y + p.h * 0.5);

    for (let i = 0; i < curses.length; i++) {
      const c = curses[i];
      if (c.msLeft > 0 && c.kind === 'whiteout') {
        this.drawWhiteoutFog(ctx, px, pyCenter, frame.time, c.msLeft);
      }
    }

    for (let i = 0; i < curses.length; i++) {
      const c = curses[i];
      if (c.msLeft <= 0 || c.kind === 'whiteout') continue;

      if (c.kind === 'slick') {
        ctx.fillStyle = '#9cf5ff';
        for (let s = 0; s < 4; s++) {
          const phase = frame.time * 9 + s * 1.6;
          if (Math.sin(phase) < 0) continue;
          const sx = px + Math.round(Math.cos(s * 2.1 + frame.time * 4) * 9);
          const sy = pyFeet - 2 - (s % 2) * 2;
          ctx.fillRect(sx - 1, sy, 3, 1);
          ctx.fillRect(sx, sy - 1, 1, 3);
        }
      } else if (c.kind === 'heavy') {
        const bob = Math.round(Math.sin(frame.time * 6) * 1.5);
        drawIcon(ctx, 'heavy', px - 6, toScreenY(p.y + p.h) - 18 + bob, 12);
      } else if (c.kind === 'flip') {
        ctx.save();
        const pulse = 0.16 + 0.06 * Math.sin(frame.time * 6);
        ctx.fillStyle = `rgba(155, 65, 235, ${pulse.toFixed(3)})`;
        ctx.fillRect(0, 0, WORLD_W, 10);
        ctx.fillRect(0, this._viewH - 10, WORLD_W, 10);
        ctx.fillRect(0, 10, 10, this._viewH - 20);
        ctx.fillRect(WORLD_W - 10, 10, 10, this._viewH - 20);
        ctx.restore();
        drawIcon(ctx, 'flip', Math.round(WORLD_W / 2 - 8), 8, 16);
      }
    }
  }

  private drawWhiteoutFog(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    time: number,
    msLeft: number,
  ): void {
    const fctx = this.fogCtx;
    const w = WORLD_W;
    const h = this._viewH;
    const fade = clamp(msLeft / 350, 0, 1);

    fctx.globalCompositeOperation = 'source-over';
    fctx.clearRect(0, 0, w, h);

    // Base dense fog veil
    fctx.fillStyle = `rgba(218, 232, 245, ${(0.92 * fade).toFixed(3)})`;
    fctx.fillRect(0, 0, w, h);

    // Drifting fog streaks
    fctx.fillStyle = `rgba(242, 249, 255, ${(0.55 * fade).toFixed(3)})`;
    for (let y = 0; y < h; y += 14) {
      const drift = Math.round(((time * (55 + (y % 3) * 18) + y * 13) % (w + 120)) - 120);
      fctx.fillRect(drift, y, 96, 8);
      fctx.fillRect(drift + w + 20, y, 70, 8);
    }

    // Punch a ~50px readable circle around the player
    fctx.globalCompositeOperation = 'destination-out';
    const grad = fctx.createRadialGradient(px, py, 30, px, py, 54);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.65, 'rgba(0,0,0,0.85)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    fctx.fillStyle = grad;
    fctx.beginPath();
    fctx.arc(px, py, 56, 0, Math.PI * 2);
    fctx.fill();

    ctx.drawImage(this.fogCanvas, 0, 0);
  }

  private drawAltitudeRuler(ctx: CanvasRenderingContext2D, frame: FrameInfo): void {
    const rx = WORLD_W - RULER_W;
    const topPad = 10;
    const botPad = 10;
    const span = this._viewH - topPad - botPad;
    const floorToY = (f: number): number =>
      topPad + Math.round((1 - clamp(f, 0, TOTAL_FLOORS) / TOTAL_FLOORS) * span);

    // Backdrop
    ctx.fillStyle = 'rgba(10, 15, 28, 0.62)';
    ctx.fillRect(rx, 4, RULER_W - 2, this._viewH - 8);
    ctx.fillStyle = 'rgba(170, 205, 235, 0.35)';
    ctx.fillRect(rx, 4, 1, this._viewH - 8);

    // Floor ticks every 5, labels every 10, camp badges
    for (let f = 0; f <= TOTAL_FLOORS; f += 5) {
      const y = floorToY(f);
      const isMajor = f % 10 === 0;
      ctx.fillStyle = isMajor ? '#d6ecff' : '#6c87a6';
      ctx.fillRect(rx + 1, y, isMajor ? 4 : 2, 1);

      if (isMajor) {
        drawPixelText(ctx, String(f), rx + RULER_W - 4, y - 2, '#d6ecff', 1, 'right');
      }

      if (f > 0 && f < TOTAL_FLOORS && frame.world.floorInfo(f).camp) {
        ctx.fillStyle = '#ff9f43';
        ctx.fillRect(rx + 2, y - 2, 3, 2);
      } else if (f === TOTAL_FLOORS) {
        ctx.fillStyle = '#ffe066';
        ctx.fillRect(rx + 2, y - 2, 3, 2);
      }
    }

    // Ghost markers
    for (let i = 0; i < frame.ghosts.length; i++) {
      const g = frame.ghosts[i];
      const gy = floorToY(g.floor);
      const col = PLAYER_COLORS[((g.color % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length][0];
      ctx.fillStyle = '#0d111c';
      ctx.fillRect(rx - 2, gy - 2, 5, 5);
      ctx.fillStyle = col;
      ctx.fillRect(rx - 1, gy - 1, 3, 3);

      const shortName = g.name.trim().slice(0, 4);
      if (shortName) {
        drawPixelText(ctx, shortName, rx - 4, gy - 2, col, 1, 'right', '#0b101c');
      }
    }

    // My marker
    const myFloor = clamp(Math.round((frame.world.player.y - TILE) / FLOOR_H), 0, TOTAL_FLOORS);
    const myY = floorToY(myFloor);
    const myCol =
      PLAYER_COLORS[((frame.color % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length][0];

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 4, myY - 3, 7, 7);
    ctx.fillStyle = myCol;
    ctx.fillRect(rx - 3, myY - 2, 5, 5);
    // Tiny pointer arrow into ruler
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx + 3, myY - 1, 2, 3);
  }

  private nextRand(): number {
    this.randState = (this.randState * 1664525 + 1013904223) >>> 0;
    return this.randState / 4294967296;
  }
}

function worldPlayer(frame: FrameInfo) {
  return frame.world.player;
}

function findSummitFlagCol(world: WorldView): number {
  const row = TOTAL_FLOORS * FLOOR_SPACING;
  const mid = Math.floor(COLS / 2);
  for (let offset = 0; offset < COLS; offset++) {
    const cRight = mid + offset;
    if (cRight > 0 && cRight < COLS - 1 && world.cell(cRight, row) !== 'empty') return cRight;
    const cLeft = mid - offset;
    if (cLeft > 0 && cLeft < COLS - 1 && world.cell(cLeft, row) !== 'empty') return cLeft;
  }
  return 2;
}

function drawCampFlag(ctx: CanvasRenderingContext2D, x: number, baseY: number, time: number): void {
  // Wooden pole
  ctx.fillStyle = '#5c3c24';
  ctx.fillRect(x, baseY - 22, 2, 22);
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(x, baseY - 23, 2, 1);

  // Small base stake / lantern
  ctx.fillStyle = '#3d2817';
  ctx.fillRect(x - 2, baseY - 2, 6, 2);
  ctx.fillStyle = '#ffb347';
  ctx.fillRect(x + 3, baseY - 4, 2, 2);

  // Waving pennant
  const wave = Math.floor(time * 7) % 3;
  ctx.fillStyle = '#e8433a';
  ctx.fillRect(x + 2, baseY - 21, 5, 6);
  ctx.fillRect(x + 7, baseY - 21 + (wave === 1 ? 1 : 0), 4, 4);
  ctx.fillRect(x + 11, baseY - 20 + (wave === 2 ? 1 : 0), 2, 2);
  ctx.fillStyle = '#ffe08a';
  ctx.fillRect(x + 3, baseY - 19, 3, 2);
}

function drawSummitFlag(ctx: CanvasRenderingContext2D, x: number, baseY: number, time: number): void {
  // Stone cairn base
  ctx.fillStyle = '#5f687a';
  ctx.fillRect(x - 5, baseY - 3, 12, 3);
  ctx.fillStyle = '#8b96ab';
  ctx.fillRect(x - 3, baseY - 5, 8, 2);

  // Golden flagpole
  ctx.fillStyle = '#d49a2a';
  ctx.fillRect(x, baseY - 28, 2, 25);
  ctx.fillStyle = '#fff099';
  ctx.fillRect(x, baseY - 30, 2, 2);

  // Grand waving summit banner
  const wave = Math.floor(time * 8) % 3;
  const wy = baseY - 27;
  ctx.fillStyle = '#3a7be8';
  ctx.fillRect(x + 2, wy, 7, 8);
  ctx.fillRect(x + 9, wy + (wave === 1 ? 1 : 0), 5, 6);
  ctx.fillRect(x + 14, wy + 1 + (wave === 2 ? 1 : 0), 3, 4);
  // Gold star / peak emblem
  ctx.fillStyle = '#ffe066';
  ctx.fillRect(x + 4, wy + 2, 3, 4);
  ctx.fillRect(x + 3, wy + 3, 5, 2);
}

function drawCloud(ctx: CanvasRenderingContext2D, x: number, topY: number, w: number): void {
  if (w < 8) return;
  ctx.fillStyle = '#87b2d4';
  ctx.fillRect(x + 2, topY + 6, w - 4, 4);
  ctx.fillStyle = '#d8eefc';
  ctx.fillRect(x + 1, topY + 2, w - 2, 5);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x + 2, topY, w - 4, 3);

  // Puffy bumps along underside & ends
  ctx.fillRect(x, topY + 2, 2, 3);
  ctx.fillRect(x + w - 2, topY + 2, 2, 3);
  ctx.fillStyle = '#b4d7f0';
  for (let bx = x + 4; bx < x + w - 6; bx += 8) {
    ctx.fillRect(bx, topY + 7, 5, 2);
  }
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function rgbCss(rgb: readonly [number, number, number]): string {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
