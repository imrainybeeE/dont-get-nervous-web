// A copy of the app's blackout/sparks.ts. Only live particles request a frame.
export class Sparks {
  #canvas;
  #ctx;
  #particles = [];
  #frame = 0;
  #last = 0;
  #width = 0;
  #height = 0;
  #motion = matchMedia("(prefers-reduced-motion: reduce)");

  constructor(canvas) {
    this.#canvas = canvas;
    this.#ctx = canvas.getContext("2d");
    this.#motion.addEventListener("change", this.#motionChanged);
  }

  #motionChanged = () => { if (this.#motion.matches) this.clear(); };

  resize() {
    if (!this.#ctx) return;
    const dpr = devicePixelRatio || 1;
    this.#width = this.#canvas.clientWidth;
    this.#height = this.#canvas.clientHeight;
    this.#canvas.width = Math.round(this.#width * dpr);
    this.#canvas.height = Math.round(this.#height * dpr);
    this.#ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  clear() {
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    this.#particles = [];
    this.#ctx?.clearRect(0, 0, this.#width, this.#height);
  }

  destroy() {
    this.clear();
    this.#motion.removeEventListener("change", this.#motionChanged);
  }

  burst(x, y, { count, color, speed, spreadX = 0, gravity = 900, up = 0.35, size = 2.2, life = 0.42 }) {
    if (!this.#ctx || this.#motion.matches) return;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const v = speed * (0.45 + Math.random() * 0.75);
      this.#particles.push({
        x: x + (Math.random() - 0.5) * spreadX, y,
        vx: Math.cos(angle) * v, vy: Math.sin(angle) * v - speed * up,
        life: life * (0.7 + Math.random() * 0.6), age: 0,
        size: size * (0.6 + Math.random() * 0.8), color, gravity
      });
    }
    if (!this.#frame) { this.#last = performance.now(); this.#frame = requestAnimationFrame(this.#draw); }
  }

  #draw = now => {
    const ctx = this.#ctx;
    const dt = Math.min(0.033, Math.max(0, (now - this.#last) / 1000));
    this.#last = now;
    ctx.clearRect(0, 0, this.#width, this.#height);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    this.#particles = this.#particles.filter(p => (p.age += dt) < p.life);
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
    if (!this.#frame) ctx.clearRect(0, 0, this.#width, this.#height);
  };
}
