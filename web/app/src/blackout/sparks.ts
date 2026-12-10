// Short-lived streak particles on a 2D canvas. The frame loop runs only while particles are alive, so the stage is
// truly idle (and black) between words.
interface Particle { x: number; y: number; vx: number; vy: number; life: number; age: number; size: number; color: string; gravity: number }

export interface BurstSpec {
  count: number; color: string; speed: number;
  spreadX?: number; gravity?: number; up?: number; size?: number; life?: number;
}

export class Sparks {
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  #particles: Particle[] = [];
  #frame = 0;
  #last = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.#canvas = canvas;
    this.#ctx = canvas.getContext("2d")!;
  }

  resize(): void {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    this.#canvas.width = Math.round(innerWidth * dpr);
    this.#canvas.height = Math.round(innerHeight * dpr);
    this.#ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  clear(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#particles = [];
    this.#ctx.clearRect(0, 0, innerWidth, innerHeight);
  }

  burst(x: number, y: number, { count, color, speed, spreadX = 0, gravity = 900, up = 0.35, size = 2.2, life = 0.42 }: BurstSpec): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const v = speed * (0.45 + Math.random() * 0.75);
      this.#particles.push({
        x: x + (Math.random() - 0.5) * spreadX, y,
        vx: Math.cos(angle) * v, vy: Math.sin(angle) * v - speed * up,
        life: life * (0.7 + Math.random() * 0.6), age: 0, size: size * (0.6 + Math.random() * 0.8), color, gravity,
      });
    }
    if (!this.#frame) { this.#last = performance.now(); this.#frame = requestAnimationFrame(this.#draw); }
  }

  #draw = (now: number): void => {
    const ctx = this.#ctx;
    const dt = Math.min(0.033, (now - this.#last) / 1000);
    this.#last = now;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    this.#particles = this.#particles.filter((p) => (p.age += dt) < p.life);
    for (const p of this.#particles) {
      p.vx *= 1 - 5 * dt;
      p.vy = p.vy * (1 - 5 * dt) + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const t = 1 - p.age / p.life;
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = t * t;
      ctx.lineWidth = p.size * (0.5 + t * 0.5);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    this.#frame = this.#particles.length ? requestAnimationFrame(this.#draw) : 0;
    if (!this.#frame) ctx.clearRect(0, 0, innerWidth, innerHeight);
  };
}
