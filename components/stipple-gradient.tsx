"use client";

import { useEffect, useRef } from "react";

type Props = { className?: string };

const clamp = (value: number) => Math.max(0, Math.min(1, value));

export function StippleGradient({ className = "" }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !context) return;

    let width = 0;
    let height = 0;
    let frame = 0;
    let previous = 0;
    const cell = 3;
    const randomAt = (x: number, y: number) => {
      const value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return value - Math.floor(value);
    };

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      width = Math.ceil(bounds.width);
      height = Math.ceil(bounds.height);
      canvas.width = width;
      canvas.height = height;
    };

    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      if (now - previous < 40) return;
      previous = now;

      const time = now * 0.00022;
      context.fillStyle = "#070708";
      context.fillRect(0, 0, width, height);

      for (let y = 0; y < height; y += cell) {
        const v = y / height;
        for (let x = 0; x < width; x += cell) {
          const u = x / width;
          const fold = Math.sin(u * 8 + time) * Math.cos(v * 7 - time * 0.8)
            + Math.sin((u + v) * 9 - time * 0.7) * 0.45
            + Math.cos((u - v) * 6 + time * 0.5) * 0.35;
          const glow = clamp((0.75 - v * 0.35 + fold * 0.24) * (0.82 + 0.18 * Math.sin(u * 5 + time)));
          const ember = clamp((Math.sin(u * 7 - v * 5 + fold + time) + 0.4) * 0.65);
          const noise = randomAt(x, y);
          if (noise > 0.88 + glow * 0.12) continue;

          let r = 255;
          let g = 46 + glow * 146;
          let b = 35 + glow * 110;
          if (ember > 0.62) { g = 178 + glow * 65; b = 59 + glow * 150; }
          if (v > 0.48 && Math.sin(u * 5 + fold) > 0.35) { g = 23 + glow * 64; b = 28 + glow * 70; }
          const size = cell * (0.58 + randomAt(x + 3, y + 7) * 0.28);
          context.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${0.42 + glow * 0.58})`;
          context.fillRect(x + (cell - size) * 0.5, y + (cell - size) * 0.5, size, size);
        }
      }
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className={`stipple-gradient ${className}`} />;
}
