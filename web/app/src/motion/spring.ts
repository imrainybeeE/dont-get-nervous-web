export interface SpringCoefficients {
  k: number;
  c: number;
}

export interface SpringTiming {
  easing: string;
  duration: number;
}

export function S(response: number, dampingRatio: number): SpringCoefficients {
  return { k: (2 * Math.PI / response) ** 2, c: 4 * Math.PI * dampingRatio / response };
}

export const MOTION = {
  panel: S(.38, 1),
  lens: S(.30, .85),
  logo: S(.28, .92),
  menu: S(.32, .88),
  toast: S(.30, .9),
  pop: S(.30, .8),
  shake: { k: 900, c: 17 },
  recede: { k: 260, c: 32 },
} as const;

export function sampleSpring({ k, c }: SpringCoefficients): SpringTiming {
  let x = 0, v = 0, t = 0;
  const out: string[] = [];
  while (t < 2) {
    for (let i = 0; i < 10; i++) {
      v += (-k * (x - 1) - c * v) / 600;
      x += v / 600;
      t += 1 / 600;
    }
    out.push(x.toFixed(4));
    if (Math.abs(x - 1) < .001 && Math.abs(v) < .02) break;
  }
  out[out.length - 1] = "1";
  return { easing: `linear(0, ${out.join(", ")})`, duration: Math.round(t * 1000) };
}
