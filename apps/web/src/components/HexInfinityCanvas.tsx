import { useEffect, useRef } from "react";
import type { WorkerPhase } from "../types/vyrkyr";

interface HexInfinityCanvasProps {
  phase: WorkerPhase;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Projected {
  sx: number;
  sy: number;
  depth: number;
  scale: number;
}

function rotatePoint(p: Vec3, rx: number, ry: number): Vec3 {
  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const x1 = p.x * cosY + p.z * sinY;
  const z1 = -p.x * sinY + p.z * cosY;

  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  const y2 = p.y * cosX - z1 * sinX;
  const z2 = p.y * sinX + z1 * cosX;

  return { x: x1, y: y2, z: z2 };
}

function project(p: Vec3, cx: number, cy: number, fov: number): Projected {
  const dist = fov + p.z;
  const scale = fov / Math.max(120, dist);
  return {
    sx: cx + p.x * scale,
    sy: cy + p.y * scale,
    depth: p.z,
    scale,
  };
}

function lemniscatePoint(t: number, radius: number): Vec3 {
  const sinT = Math.sin(t);
  const cosT = Math.cos(t);
  const denom = 1 + sinT * sinT;
  return {
    x: (radius * cosT) / denom,
    y: (radius * 0.72 * sinT * cosT) / denom,
    z: radius * 0.34 * Math.sin(2 * t),
  };
}

/**
 * Hardware-accelerated 3D Hexagonal Infinity Core.
 * Renders a twin-strand lemniscate connected by hexagonal cross-ribs in Bone White,
 * with a live Signal Vermilion energy pulse driven by WorkerPhase.
 */
export function HexInfinityCanvas({ phase }: HexInfinityCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerTiltRef = useRef<{ rx: number; ry: number }>({ rx: 0.32, ry: 0 });
  const phaseRef = useRef<WorkerPhase>(phase);
  phaseRef.current = phase;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rafId = 0;
    let angle = 0.4;
    let pulseHead = 0;
    let lastTime = performance.now();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const drawHexagon = (x: number, y: number, r: number, stroke: string, lineWidth = 1) => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = x + r * Math.cos(a);
        const py = y + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    };

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const activePhase = phaseRef.current;
      const speedMult =
        activePhase === "EXECUTING" || activePhase === "BROWSING"
          ? 1.9
          : activePhase === "PLANNING"
            ? 1.25
            : activePhase === "TAKEOVER_REQUIRED"
              ? 0.5
              : 0.4;

      if (!reducedMotion) {
        angle += dt * 0.55 * speedMult;
        pulseHead = (pulseHead + dt * 0.48 * speedMult) % 1;
      }

      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const cx = w / 2;
      const cy = h / 2;
      const radius = Math.min(w * 0.36, h * 0.62);
      const fov = 420;

      ctx.clearRect(0, 0, w, h);

      // Outer structural hexagonal constraint frame
      drawHexagon(cx, cy, Math.min(w, h) * 0.44, "rgba(245, 245, 242, 0.14)", 1);
      drawHexagon(cx, cy, Math.min(w, h) * 0.31, "rgba(245, 245, 242, 0.08)", 1);

      const segments = 54;
      const rx = pointerTiltRef.current.rx;
      const ry = angle + pointerTiltRef.current.ry;

      const strandA: Projected[] = [];
      const strandB: Projected[] = [];

      for (let i = 0; i < segments; i++) {
        const t = (i / segments) * Math.PI * 2;
        const base = lemniscatePoint(t, radius);
        const offset = 11;
        const pA: Vec3 = {
          x: base.x,
          y: base.y + Math.cos(t * 2) * offset,
          z: base.z + Math.sin(t * 2) * offset,
        };
        const pB: Vec3 = {
          x: base.x,
          y: base.y - Math.cos(t * 2) * offset,
          z: base.z - Math.sin(t * 2) * offset,
        };
        strandA.push(project(rotatePoint(pA, rx, ry), cx, cy, fov));
        strandB.push(project(rotatePoint(pB, rx, ry), cx, cy, fov));
      }

      const signalRgb =
        activePhase === "TAKEOVER_REQUIRED"
          ? "245, 158, 11"
          : activePhase === "ERROR"
            ? "239, 68, 68"
            : "255, 69, 0";

      for (let i = 0; i < segments; i++) {
        const next = (i + 1) % segments;
        const a0 = strandA[i]!;
        const a1 = strandA[next]!;
        const b0 = strandB[i]!;
        const b1 = strandB[next]!;

        const normPos = i / segments;
        const distToPulse = Math.min(
          Math.abs(normPos - pulseHead),
          1 - Math.abs(normPos - pulseHead),
        );
        const pulseStrength = Math.max(0, 1 - distToPulse * 7.5);
        const depthAlpha = Math.max(0.22, Math.min(0.95, 0.65 - a0.depth / (radius * 2.5)));

        const strokeColor =
          pulseStrength > 0.12
            ? `rgba(${signalRgb}, ${Math.min(1, 0.35 + pulseStrength * 0.65)})`
            : `rgba(245, 245, 242, ${depthAlpha})`;

        ctx.lineWidth = pulseStrength > 0.25 ? 2 : 1.1;
        ctx.strokeStyle = strokeColor;

        ctx.beginPath();
        ctx.moveTo(a0.sx, a0.sy);
        ctx.lineTo(a1.sx, a1.sy);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(b0.sx, b0.sy);
        ctx.lineTo(b1.sx, b1.sy);
        ctx.stroke();

        // Hexagonal cross-ribs every 3 segments
        if (i % 3 === 0) {
          ctx.beginPath();
          ctx.moveTo(a0.sx, a0.sy);
          ctx.lineTo(b0.sx, b0.sy);
          ctx.strokeStyle =
            pulseStrength > 0.2
              ? `rgba(${signalRgb}, 0.9)`
              : `rgba(245, 245, 242, ${depthAlpha * 0.55})`;
          ctx.lineWidth = 1;
          ctx.stroke();

          if (i % 6 === 0) {
            drawHexagon(
              (a0.sx + b0.sx) / 2,
              (a0.sy + b0.sy) / 2,
              4.2 * a0.scale,
              pulseStrength > 0.2
                ? `rgba(${signalRgb}, 0.95)`
                : `rgba(245, 245, 242, ${depthAlpha * 0.7})`,
              1,
            );
          }
        }
      }

      if (!reducedMotion) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const ny = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    pointerTiltRef.current = {
      rx: 0.32 + ny * 0.55,
      ry: nx * 0.8,
    };
  };

  return (
    <canvas
      ref={canvasRef}
      className="core-canvas"
      onPointerMove={handlePointerMove}
      aria-label={`Live 3D Hexagonal Infinity Core showing worker state: ${phase}`}
    />
  );
}
