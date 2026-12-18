/**
 * The sign-in password choreography, drawn on a full-screen layer above the
 * page so the dots can leave the field. Everything here works from dot
 * positions and their count only; it never sees the password.
 *
 * One timeline per outcome drives the line, the dots, the ring, the check and
 * the hand-offs (clear the field, show the message, open the app), so they
 * stay in step. Positions come from spring and gravity maths, applied as
 * transforms each frame.
 */

export type Pt = { x: number; y: number };

const NS = "http://www.w3.org/2000/svg";
const DOT = 16; // drawn size; scaled down to the field's 7px so growth stays sharp
const FIELD_DOT = 7;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const outCubic = (t: number) => 1 - (1 - t) ** 3;
const inQuad = (t: number) => t * t;
const inOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a));

/** A damped spring (mass 1) at `t` seconds, from `from` towards `to`. */
export function spring(t: number, from: number, to: number, stiffness: number, damping: number, v0 = 0) {
  if (t <= 0) return from;
  const w0 = Math.sqrt(stiffness);
  const x0 = from - to;
  if (damping < 1) {
    const wd = w0 * Math.sqrt(1 - damping * damping);
    const e = Math.exp(-damping * w0 * t);
    return to + e * (x0 * Math.cos(wd * t) + ((v0 + damping * w0 * x0) / wd) * Math.sin(wd * t));
  }
  return to + Math.exp(-w0 * t) * (x0 + (v0 + w0 * x0) * t);
}

/** Fixed per-position variation, so motion looks loose without using the password. */
const jitter = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

function run(frame: (ms: number) => boolean) {
  let id = 0;
  let start = -1;
  const step = (now: number) => {
    if (start < 0) start = now;
    if (frame(now - start)) id = requestAnimationFrame(step);
  };
  id = requestAnimationFrame(step);
  return () => cancelAnimationFrame(id);
}

function makeStage() {
  const root = document.createElement("div");
  root.className = "ui-stage";
  root.setAttribute("aria-hidden", "true");
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(innerWidth));
  svg.setAttribute("height", String(innerHeight));
  root.append(svg);
  document.body.append(root);
  return { root, svg, remove: () => root.remove() };
}

function svgEl<K extends keyof SVGElementTagNameMap>(svg: SVGSVGElement, tag: K, cls: string) {
  const el = document.createElementNS(NS, tag);
  el.setAttribute("class", cls);
  svg.append(el);
  return el;
}

function makeDot(root: HTMLElement) {
  const el = document.createElement("span");
  el.className = "ui-stage-dot";
  root.append(el);
  return el;
}

function place(el: HTMLElement, x: number, y: number, scale = 1, opacity = 1, rot = 0) {
  const s = (scale * FIELD_DOT) / DOT;
  el.style.transform = `translate3d(${x - DOT / 2}px,${y - DOT / 2}px,0) rotate(${rot}deg) scale(${s})`;
  el.style.opacity = String(opacity);
}

/**
 * Refused: the dots drop onto the line, which stretches into a sling and
 * gathers them at its lowest point; it snaps back and flings them up and out,
 * growing as they come towards the viewer, until gravity takes them off-screen.
 */
export function playFailure(o: {
  dots: Pt[];
  field: DOMRect;
  /** The dots have left the field: clear it and let typing resume. */
  onLaunch: () => void;
  /** Time to show the message. */
  onReveal: () => void;
  /** The line has settled flat again. */
  onSettled: () => void;
}) {
  const { root, svg, remove } = makeStage();
  const line = svgEl(svg, "path", "ui-stage-line is-error");
  const F = o.field;
  const x0 = F.left + 12;
  const x1 = F.right - 12;
  const yb = F.bottom - 1.5;
  const vx = F.left + F.width * 0.58;
  const D = clamp(F.height * 1.35, 44, 62);
  const n = o.dots.length;
  const order = o.dots.map((p, i) => ({ p, i })).sort((a, b) => a.p.x - b.p.x);
  const els = order.map(() => makeDot(root));

  // Where each dot ends up on its arm of the sling: bunched near the vertex.
  const left = order.filter((d) => d.p.x <= vx);
  const right = order.filter((d) => d.p.x > vx);
  const slot = new Map<number, { side: -1 | 1; u0: number; u1: number }>();
  const armLen = Math.hypot(vx - x0, D);
  left.forEach((d, k) => {
    const fromVertex = left.length - 1 - k;
    slot.set(d.i, { side: -1, u0: clamp((d.p.x - x0) / (vx - x0), 0, 0.98), u1: 1 - (fromVertex * 8.5 + 4) / armLen });
  });
  right.forEach((d, k) => {
    const armR = Math.hypot(x1 - vx, D);
    slot.set(d.i, { side: 1, u0: clamp((x1 - d.p.x) / (x1 - vx), 0, 0.98), u1: 1 - (k * 8.5 + 4) / armR });
  });

  const T_DROP = 150;
  const T_REL = 620;
  const T_LAUNCH = 650;
  const depth = (t: number) =>
    t < T_REL ? D * outCubic(seg(t, 40, T_REL - 20)) : spring((t - T_REL) / 1000, D, 0, 520, 0.32);
  const lineY = (x: number, d: number) => {
    if (d >= 0) return x <= vx ? yb + (d * (x - x0)) / (vx - x0) : yb + (d * (x1 - x)) / (x1 - vx);
    const u = (x - x0) / (x1 - x0);
    return yb + 2 * d * u * (1 - u) * 2 * 0.5 * 2; // hump peaks at d
  };

  type Flight = { x: number; y: number; vx: number; vy: number; spin: number; gone: boolean };
  const flights: Flight[] = [];
  let launched = false;
  let settled = false;
  const G = 2300;

  const stop = run((t) => {
    const d = depth(t);
    if (!settled) {
      line.setAttribute(
        "d",
        d >= 0 ? `M${x0} ${yb} L${vx} ${yb + d} L${x1} ${yb}` : `M${x0} ${yb} Q${(x0 + x1) / 2} ${yb + 2 * d} ${x1} ${yb}`,
      );
    }
    if (!settled && t > T_REL + 650) {
      settled = true;
      line.remove();
      // The message comes in now: the layout may move once nothing rides on the field.
      o.onReveal();
      o.onSettled();
    }

    if (t < T_LAUNCH) {
      order.forEach((d0, k) => {
        const s = slot.get(d0.i)!;
        const end = s.side < 0 ? { x: x0, y: yb } : { x: x1, y: yb };
        const V = { x: vx, y: yb + d };
        if (t < T_DROP) {
          const k1 = inQuad(seg(t, 0, T_DROP));
          place(els[k], d0.p.x, lerp(d0.p.y, lineY(d0.p.x, d) - 4.5, k1));
          return;
        }
        const u = lerp(s.u0, s.u1, inOutCubic(seg(t, T_DROP, T_REL - 30)));
        place(els[k], lerp(end.x, V.x, u), lerp(end.y, V.y, u) - 4.5, 0.96);
      });
      return true;
    }

    if (!launched) {
      launched = true;
      order.forEach((d0, k) => {
        const s = slot.get(d0.i)!;
        const end = s.side < 0 ? { x: x0, y: yb } : { x: x1, y: yb };
        const V = { x: vx, y: yb + depth(T_LAUNCH) };
        const px = lerp(end.x, V.x, s.u1);
        const py = lerp(end.y, V.y, s.u1) - 4.5;
        const a = (-90 + ((n > 1 ? k / (n - 1) : 0.5) - 0.5) * 150 + (jitter(k, 4) - 0.5) * 16) * (Math.PI / 180);
        const speed = 1000 + jitter(k, 5) * 320;
        flights.push({ x: px, y: py, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed - 120, spin: (jitter(k, 6) - 0.5) * 720, gone: false });
      });
      o.onLaunch();
    }

    const tau = (t - T_LAUNCH) / 1000;
    let live = 0;
    flights.forEach((f, k) => {
      if (f.gone) return;
      const x = f.x + f.vx * tau;
      const y = f.y + f.vy * tau + 0.5 * G * tau * tau;
      const grow = 1 + 1.5 * (1 - Math.exp(-tau / 0.35));
      const r = (DOT / 2) * grow;
      if (y - r > innerHeight + 10 || x + r < -40 || x - r > innerWidth + 40) {
        f.gone = true;
        els[k].remove();
        return;
      }
      live++;
      place(els[k], x, y, grow, tau > 1.55 ? clamp(1 - (tau - 1.55) / 0.2) : 1, f.spin * tau);
    });
    if ((live === 0 && settled) || tau > 1.8) {
      remove();
      if (!settled) {
        o.onReveal();
        o.onSettled();
      }
      return false;
    }
    return true;
  });

  return () => {
    stop();
    remove();
  };
}

/**
 * Confirmed by the server: the dots settle on the line, which bends into an
 * arc, rises to the middle of the card and curls into a ring; inside it they
 * gather into a smile and then a checkmark that draws itself solid. After a
 * moment the ring opens onto the app.
 */
export function playSuccess(o: {
  dots: Pt[];
  field: DOMRect;
  /** Centre of the space above the button. */
  center: Pt;
  radius: number;
  /** Fade the rest of the card. */
  onFade: () => void;
  /** Hand over to the reveal; receives a function that removes this layer. */
  onOpen: (removeLayer: () => void) => void;
}) {
  const { root, svg, remove } = makeStage();
  const arc = svgEl(svg, "path", "ui-stage-line is-success");
  const comet = svgEl(svg, "circle", "ui-stage-comet");
  const tick = svgEl(svg, "path", "ui-stage-tick");
  const F = o.field;
  const O = o.center;
  const R = o.radius;
  const yb = F.bottom - 1.5;
  const sorted = [...o.dots].sort((a, b) => a.x - b.x);
  const n = sorted.length;
  const els = sorted.map(() => makeDot(root));

  // The check, relative to the ring's centre.
  const P = [
    { x: O.x - 0.4 * R, y: O.y + 0.02 * R },
    { x: O.x - 0.1 * R, y: O.y + 0.32 * R },
    { x: O.x + 0.42 * R, y: O.y - 0.28 * R },
  ];
  tick.setAttribute("d", `M${P[0].x} ${P[0].y} L${P[1].x} ${P[1].y} L${P[2].x} ${P[2].y}`);
  tick.setAttribute("pathLength", "1");
  tick.style.transformOrigin = `${O.x}px ${O.y}px`;
  tick.style.strokeWidth = String(Math.max(6, R * 0.1));
  // The dots swell to suit the ring as they rise into it.
  const big = Math.max(1, (R * 0.085) / FIELD_DOT);
  comet.setAttribute("cx", String(O.x));
  comet.setAttribute("cy", String(O.y));
  comet.setAttribute("r", String(R));
  comet.setAttribute("pathLength", "1");
  const l1 = Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y);
  const l2 = Math.hypot(P[2].x - P[1].x, P[2].y - P[1].y);
  const onCheck = (u: number): Pt => {
    const s = u * (l1 + l2);
    if (s <= l1) return { x: lerp(P[0].x, P[1].x, s / l1), y: lerp(P[0].y, P[1].y, s / l1) };
    const v = (s - l1) / l2;
    return { x: lerp(P[1].x, P[2].x, v), y: lerp(P[1].y, P[2].y, v) };
  };

  const ARC_FROM = 0.25;
  const OPEN = 2 * Math.PI * 0.8;
  const geometry = (t: number) => {
    const m = inOutCubic(seg(t, 90, 620));
    const close = outCubic(seg(t, 520, 760));
    const theta = lerp(lerp(ARC_FROM, OPEN, m), 2 * Math.PI - 0.0005, close);
    const L = m < 1 ? lerp(F.width - 24, OPEN * R, m) : theta * R;
    const r = close > 0 ? R : L / theta;
    const bx = lerp(F.left + F.width / 2, O.x, m);
    const by = lerp(yb, O.y + R, m);
    return { theta, r, c: { x: bx, y: by - r } };
  };
  const arcPath = (g: ReturnType<typeof geometry>) => {
    const a1 = Math.PI / 2 - g.theta / 2;
    const a2 = Math.PI / 2 + g.theta / 2;
    const s = { x: g.c.x + g.r * Math.cos(a1), y: g.c.y + g.r * Math.sin(a1) };
    const e = { x: g.c.x + g.r * Math.cos(a2), y: g.c.y + g.r * Math.sin(a2) };
    return `M${s.x} ${s.y} A${g.r} ${g.r} 0 ${g.theta > Math.PI ? 1 : 0} 1 ${e.x} ${e.y}`;
  };
  const onRing = (t: number, j: number): Pt => {
    const g = geometry(t);
    const ri = g.r - (big * FIELD_DOT) / 2 - 5;
    const m = inOutCubic(seg(t, 90, 620));
    const gap = lerp(12, Math.min(big * FIELD_DOT + 3, (Math.PI * ri * 0.9) / Math.max(n, 1)), m);
    const drift = 0.55 * inOutCubic(seg(t, 420, 760));
    const a = Math.PI / 2 + drift - (j - (n - 1) / 2) * (gap / ri);
    return { x: g.c.x + ri * Math.cos(a), y: g.c.y + ri * Math.sin(a) };
  };
  const smile = (j: number): Pt => {
    const b = lerp(Math.PI - 0.45, 0.45, n > 1 ? j / (n - 1) : 0.5);
    return { x: O.x + 0.42 * R * Math.cos(b), y: O.y + 0.42 * R * Math.sin(b) + 0.05 * R };
  };

  const T_SMILE = 720;
  const T_CHECK = 840;
  const T_DRAW = 930;
  const T_OPEN = 1300;
  let faded = false;
  let opened = false;
  const frozen = sorted.map((_, j) => onRing(T_SMILE, j));
  const atCheck = sorted.map((_, j) => {
    const u = (T_CHECK - T_SMILE - j * 8) / 1000;
    const s = smile(j);
    return { x: spring(u, frozen[j].x, s.x, 380, 0.78), y: spring(u, frozen[j].y, s.y, 380, 0.78) };
  });

  // The reference plays this a touch quicker than the timings above read.
  const stop = run((raw) => {
    const t = raw * 1.15;
    if (!faded && t > 140) {
      faded = true;
      o.onFade();
    }
    const g = geometry(t);
    arc.setAttribute("d", arcPath(g));

    sorted.forEach((p0, j) => {
      let p: Pt;
      if (t < T_SMILE) {
        const drop = { x: p0.x, y: lerp(p0.y, yb - 4.5, inQuad(seg(t, 0, 150))) };
        const ring = onRing(t, j);
        const k = inOutCubic(seg(t, 60, 320));
        p = { x: lerp(drop.x, ring.x, k), y: lerp(drop.y, ring.y, k) };
      } else if (t < T_CHECK + j * 6) {
        const u = (t - T_SMILE - j * 8) / 1000;
        const s = smile(j);
        p = { x: spring(u, frozen[j].x, s.x, 380, 0.78), y: spring(u, frozen[j].y, s.y, 380, 0.78) };
      } else {
        const u = (t - T_CHECK - j * 6) / 1000;
        const c = onCheck(n > 1 ? j / (n - 1) : 0.5);
        p = { x: spring(u, atCheck[j].x, c.x, 420, 0.62), y: spring(u, atCheck[j].y, c.y, 420, 0.62) };
      }
      place(els[j], p.x, p.y, lerp(1, big, inOutCubic(seg(t, 90, 620))), 1 - seg(t, T_DRAW + 30, T_DRAW + 140));
    });

    tick.style.strokeDashoffset = String(1 - outCubic(seg(t, T_DRAW, T_DRAW + 140)));
    const pop = t > T_DRAW ? spring((t - T_DRAW) / 1000, 0.9, 1, 500, 0.5) : 0.9;
    tick.style.transform = `scale(${pop})`;
    tick.style.opacity = String(1 - seg(t, T_OPEN, T_OPEN + 90));
    comet.style.opacity = String(seg(t, 560, 680) * (1 - seg(t, 1200, 1300)));
    comet.style.strokeDashoffset = String(-(t - 560) / 900);

    if (!opened && t > T_OPEN + 60) {
      opened = true;
      o.onOpen(remove);
      return false;
    }
    return true;
  });

  return () => {
    stop();
    remove();
  };
}

/**
 * Open the app from inside the ring: the next page appears in a circle that
 * grows from the ring to the whole window. Falls back to a plain navigation.
 */
export function revealFrom(center: Pt, radius: number, removeLayer: () => void, go: () => void, from: string) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => Promise<void>) => {
      ready: Promise<void>;
      finished: Promise<void>;
      skipTransition: () => void;
    };
  };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    go();
    window.setTimeout(removeLayer, 400);
    return;
  }
  const root = document.documentElement;
  root.classList.add("ui-reveal");
  root.style.setProperty("--wp-cx", `${center.x}px`);
  root.style.setProperty("--wp-cy", `${center.y}px`);
  // The ring that widens with the opening: its own layer in the new view.
  const rim = document.createElement("div");
  rim.className = "ui-rim";
  rim.setAttribute("aria-hidden", "true");
  let late = false;
  const vt = doc.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        go();
        const t0 = performance.now();
        // Wait until the next page has replaced this one.
        const wait = () => {
          // The router keeps the old page around, hidden; check that it is no longer shown.
          const old = document.querySelector<HTMLElement>(".ui-solo [data-phase]");
          const left = location.pathname !== from && (!old || !old.checkVisibility());
          late = !left && performance.now() - t0 > 2000;
          if (left || late) {
            removeLayer();
            if (!late) document.body.append(rim);
            // Not requestAnimationFrame: frames are paused until this resolves.
            window.setTimeout(resolve, 0);
          } else window.setTimeout(wait, 16);
        };
        wait();
      }),
  );
  vt.ready
    .then(() => {
      // The app was slow to arrive: no reveal of a page that isn't there yet.
      if (late) return vt.skipTransition();
      const far = Math.hypot(Math.max(center.x, innerWidth - center.x), Math.max(center.y, innerHeight - center.y)) + 8;
      const timing = { duration: 500, easing: "cubic-bezier(.65,0,.25,1)", fill: "both" as const };
      root.animate(
        { clipPath: [`circle(${radius}px at ${center.x}px ${center.y}px)`, `circle(${far}px at ${center.x}px ${center.y}px)`] },
        { ...timing, pseudoElement: "::view-transition-new(root)" },
      );
      root.animate({ "--wp-r": [`${radius}px`, `${far}px`] }, { ...timing, pseudoElement: "::view-transition-new(wp-rim)" });
    })
    .catch(() => undefined);
  vt.finished
    .finally(() => {
      rim.remove();
      root.classList.remove("ui-reveal");
    })
    .catch(() => undefined);
}
