import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';

const INTRO_SEEN_KEY = 'vtr_landing_intro_seen';

const PILL_HOME: readonly [number, number][] = [
  [0.27, 0.42],
  [0.58, 0.24],
  [0.66, 0.64],
];

const OWL_EYE_CENTERS: readonly [number, number][] = [
  [0.267, 0.421],
  [0.725, 0.421],
];

export function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function hasSeenIntro(): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(INTRO_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markIntroSeen(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(INTRO_SEEN_KEY, '1');
    }
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

export interface LandingIntroState {
  introMounted: boolean;
  introFading: boolean;
  navVisible: boolean;
  pillVisible: [boolean, boolean, boolean];
  pillMode: 'row' | 'scatter';
  reducedMotion: boolean;
}

/**
 * Orchestrates the one-time-per-session intro overlay, sequential pill reveal,
 * nav fade-in, and body scroll lock with cleanup on unmount.
 */
export function useLandingIntro(): LandingIntroState {
  const [reducedMotion] = useState<boolean>(() => getPrefersReducedMotion());
  const [skipOnMount] = useState<boolean>(() => getPrefersReducedMotion() || hasSeenIntro());

  const [introMounted, setIntroMounted] = useState<boolean>(() => !skipOnMount);
  const [introFading, setIntroFading] = useState<boolean>(false);
  const [navVisible, setNavVisible] = useState<boolean>(() => skipOnMount);
  const [pillVisible, setPillVisible] = useState<[boolean, boolean, boolean]>(() =>
    skipOnMount ? [true, true, true] : [false, false, false]
  );
  const [pillMode, setPillMode] = useState<'row' | 'scatter'>(() =>
    skipOnMount ? 'scatter' : 'row'
  );

  useEffect(() => {
    const prevMargin = document.body.style.margin;
    document.body.style.margin = '0';

    if (skipOnMount) {
      return () => {
        document.body.style.margin = prevMargin;
      };
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const timers: number[] = [];

    timers.push(
      window.setTimeout(() => {
        setPillVisible((prev) => [true, prev[1], prev[2]]);
      }, 300)
    );
    timers.push(
      window.setTimeout(() => {
        setPillVisible((prev) => [prev[0], true, prev[2]]);
      }, 1000)
    );
    timers.push(
      window.setTimeout(() => {
        setPillVisible((prev) => [prev[0], prev[1], true]);
      }, 1160)
    );
    timers.push(
      window.setTimeout(() => {
        markIntroSeen();
        document.body.style.overflow = prevOverflow;
        setPillMode('scatter');
        setNavVisible(true);
        setIntroFading(true);
      }, 2400)
    );
    timers.push(
      window.setTimeout(() => {
        setIntroMounted(false);
      }, 3400)
    );

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      document.body.style.overflow = prevOverflow;
      document.body.style.margin = prevMargin;
    };
  }, [skipOnMount]);

  return {
    introMounted,
    introFading,
    navVisible,
    pillVisible,
    pillMode,
    reducedMotion,
  };
}

interface PillPhysics {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hx: number;
  hy: number;
}

/**
 * Drives the three draggable pills with spring physics, idle drift,
 * and live SVG polygon/dot connectors, pausing when the tab is hidden.
 */
export function useDraggablePills(options: {
  stageRef: RefObject<HTMLDivElement | null>;
  pillRefs: MutableRefObject<(HTMLSpanElement | null)[]>;
  dotRefs: MutableRefObject<(SVGCircleElement | null)[]>;
  polyRef: RefObject<SVGPolygonElement | null>;
  pillMode: 'row' | 'scatter';
  reducedMotion: boolean;
}): void {
  const { stageRef, pillRefs, dotRefs, polyRef, pillMode, reducedMotion } = options;
  const modeRef = useRef<'row' | 'scatter'>(pillMode);
  const placeFnRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    modeRef.current = pillMode;
    placeFnRef.current?.();
  }, [pillMode]);

  useEffect(() => {
    const stage = stageRef.current;
    const poly = polyRef.current;
    const pills = pillRefs.current;
    const dots = dotRefs.current;

    if (!stage || !poly || pills.length < 3 || pills.some((p) => !p)) {
      return;
    }

    const activePills = pills as HTMLSpanElement[];
    const state: PillPhysics[] = activePills.map(() => ({
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      hx: 0,
      hy: 0,
    }));

    let dragIndex = -1;
    let rafId = 0;
    let disposed = false;
    const t0 = performance.now();

    const place = () => {
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (modeRef.current === 'row') {
        const widths = activePills.map((p) => p.offsetWidth);
        const total = widths.reduce((sum, item) => sum + item, 0) + 16 * (activePills.length - 1);
        let x = w / 2 - total / 2;
        activePills.forEach((_, i) => {
          state[i].hx = x + widths[i] / 2;
          state[i].hy = h / 2;
          x += widths[i] + 16;
        });
      } else {
        activePills.forEach((_, i) => {
          state[i].hx = PILL_HOME[i][0] * w;
          state[i].hy = PILL_HOME[i][1] * h;
        });
      }
    };

    const snap = () => {
      state.forEach((s) => {
        s.x = s.hx;
        s.y = s.hy;
      });
    };

    const renderPositions = () => {
      activePills.forEach((pill, i) => {
        const s = state[i];
        pill.style.transform = `translate(${(s.x - pill.offsetWidth / 2).toFixed(1)}px,${(
          s.y -
          pill.offsetHeight / 2
        ).toFixed(1)}px)`;
        const dot = dots[i];
        if (dot) {
          dot.setAttribute('cx', s.x.toFixed(1));
          dot.setAttribute('cy', s.y.toFixed(1));
        }
      });
      poly.setAttribute(
        'points',
        state.map((s) => `${s.x.toFixed(1)},${s.y.toFixed(1)}`).join(' ')
      );
    };

    const frame = (now: number) => {
      if (disposed || document.hidden) {
        rafId = 0;
        return;
      }
      const t = (now - t0) / 1000;
      const dr = reducedMotion || modeRef.current === 'row' ? 0 : 1;

      activePills.forEach((_, i) => {
        const s = state[i];
        if (dragIndex !== i) {
          const tx = s.hx + Math.sin(t * 0.7 + i * 2) * 7 * dr;
          const ty = s.hy + Math.cos(t * 0.6 + i * 1.7) * 6 * dr;
          s.vx += (tx - s.x) * 0.06;
          s.vy += (ty - s.y) * 0.06;
          s.vx *= 0.82;
          s.vy *= 0.82;
          s.x += s.vx;
          s.y += s.vy;
        }
      });

      renderPositions();
      rafId = window.requestAnimationFrame(frame);
    };

    const startLoop = () => {
      if (!rafId && !disposed && !document.hidden) {
        rafId = window.requestAnimationFrame(frame);
      }
    };

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    placeFnRef.current = place;
    place();
    snap();
    renderPositions();
    startLoop();

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (disposed) return;
        place();
        if (modeRef.current === 'row') {
          snap();
        }
        renderPositions();
      });
    }

    const cleanups: (() => void)[] = [];

    activePills.forEach((pill, i) => {
      const onPointerDown = (e: PointerEvent) => {
        dragIndex = i;
        pill.setPointerCapture(e.pointerId);
        e.preventDefault();
      };
      const onPointerMove = (e: PointerEvent) => {
        if (dragIndex !== i) return;
        const r = stage.getBoundingClientRect();
        state[i].x = e.clientX - r.left;
        state[i].y = e.clientY - r.top;
        state[i].vx = 0;
        state[i].vy = 0;
      };
      const onPointerUp = () => {
        if (dragIndex === i) dragIndex = -1;
      };

      pill.addEventListener('pointerdown', onPointerDown);
      pill.addEventListener('pointermove', onPointerMove);
      pill.addEventListener('pointerup', onPointerUp);
      pill.addEventListener('pointercancel', onPointerUp);

      cleanups.push(() => {
        pill.removeEventListener('pointerdown', onPointerDown);
        pill.removeEventListener('pointermove', onPointerMove);
        pill.removeEventListener('pointerup', onPointerUp);
        pill.removeEventListener('pointercancel', onPointerUp);
      });
    });

    const onResize = () => place();
    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      placeFnRef.current = null;
      stopLoop();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      cleanups.forEach((fn) => fn());
    };
  }, [stageRef, pillRefs, dotRefs, polyRef, reducedMotion]);
}

/**
 * Updates collage panel vertical parallax and scroll-linked word highlighting.
 */
export function useScrollParallaxAndHighlight(options: {
  panelRefs: MutableRefObject<(HTMLDivElement | null)[]>;
  panelSpeeds: readonly number[];
  highlightRefs: MutableRefObject<(HTMLParagraphElement | null)[]>;
}): void {
  const { panelRefs, panelSpeeds, highlightRefs } = options;

  useEffect(() => {
    let rafId = 0;

    const updateOnScroll = () => {
      rafId = 0;
      const y = window.scrollY;
      const vh = window.innerHeight;

      panelRefs.current.forEach((panel, idx) => {
        if (!panel) return;
        const speed = panelSpeeds[idx] ?? 0;
        panel.style.transform = `translateY(${((y * speed) / 100).toFixed(1)}px)`;
      });

      highlightRefs.current.forEach((paragraph) => {
        if (!paragraph) return;
        const spans = paragraph.children;
        const total = spans.length;
        if (total === 0) return;

        const rect = paragraph.getBoundingClientRect();
        const progress = Math.max(0, Math.min(1, (vh * 0.82 - rect.top) / (rect.height + vh * 0.28)));
        const activeCount = Math.round(progress * total);

        for (let i = 0; i < total; i++) {
          const span = spans[i] as HTMLElement;
          const nextClass = i < activeCount ? 'on' : '';
          if (span.className !== nextClass) {
            span.className = nextClass;
          }
        }
      });
    };

    const onScroll = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(updateOnScroll);
      }
    };

    updateOnScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [panelRefs, panelSpeeds, highlightRefs]);
}

/**
 * Reveals elements with `.rv` -> `.in` once when entering the viewport.
 */
export function useRevealObserver(revealRefs: MutableRefObject<(HTMLElement | null)[]>): void {
  useEffect(() => {
    const targets = revealRefs.current.filter((el): el is HTMLElement => Boolean(el));
    if (targets.length === 0) return;

    if (typeof IntersectionObserver === 'undefined') {
      targets.forEach((el) => el.classList.add('in'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.15 }
    );

    targets.forEach((el) => observer.observe(el));

    return () => {
      observer.disconnect();
    };
  }, [revealRefs]);
}

export interface OwlEyeTarget {
  container: HTMLDivElement | null;
  leftIris: HTMLImageElement | null;
  rightIris: HTMLImageElement | null;
}

/**
 * Smoothly tracks the pointer with the owl irises using the reference geometry,
 * pausing the animation loop when the tab is hidden or reduced motion is enabled.
 */
export function useOwlEyeTracking(
  owlTargetsRef: MutableRefObject<OwlEyeTarget[]>,
  reducedMotion: boolean
): void {
  useEffect(() => {
    if (reducedMotion) return;

    const states = owlTargetsRef.current.map(() => [
      [0, 0],
      [0, 0],
    ]);

    let mx = window.innerWidth / 2;
    let my = window.innerHeight / 2;
    let rafId = 0;
    let disposed = false;

    const tick = () => {
      if (disposed || document.hidden) {
        rafId = 0;
        return;
      }

      owlTargetsRef.current.forEach((target, idx) => {
        const container = target.container;
        const irises = [target.leftIris, target.rightIris];
        if (!container || !irises[0] || !irises[1]) return;

        const rect = container.getBoundingClientRect();
        if (!rect.width) return;
        const maxTravel = rect.width * 0.0306;
        const pos = states[idx] ?? (states[idx] = [[0, 0], [0, 0]]);

        for (let i = 0; i < 2; i++) {
          const dx = mx - (rect.left + OWL_EYE_CENTERS[i][0] * rect.width);
          const dy = my - (rect.top + OWL_EYE_CENTERS[i][1] * rect.height);
          const dist = Math.hypot(dx, dy) || 1;
          const k = Math.min(dist / (rect.width * 1.2), 1) * maxTravel;

          pos[i][0] += ((dx / dist) * k - pos[i][0]) * 0.18;
          pos[i][1] += ((dy / dist) * k - pos[i][1]) * 0.18;

          irises[i]!.style.transform = `translate(${pos[i][0].toFixed(2)}px,${pos[i][1].toFixed(2)}px)`;
        }
      });

      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (!rafId && !disposed && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const stopLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      mx = e.clientX;
      my = e.clientY;
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startLoop();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    document.addEventListener('visibilitychange', onVisibilityChange);
    startLoop();

    return () => {
      disposed = true;
      stopLoop();
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [owlTargetsRef, reducedMotion]);
}
