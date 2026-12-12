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
    let pointerX = 0.5;
    let pointerY = 0.5;
    let targetX = 0.5;
    let targetY = 0.5;
    const cell = 3.2;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

    const trackPointer = (event: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect();
      const inside = event.clientX >= bounds.left && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      targetX = inside ? (event.clientX - bounds.left) / bounds.width : 0.5;
      targetY = inside ? (event.clientY - bounds.top) / bounds.height : 0.5;
    };

    const render = (now: number) => {
      if (!reducedMotion) frame = requestAnimationFrame(render);
      if (now - previous < 32) return;
      previous = now;

      const time = now * 0.00062;
      pointerX += (targetX - pointerX) * 0.035;
      pointerY += (targetY - pointerY) * 0.035;
      context.fillStyle = "#09070b";
      context.fillRect(0, 0, width, height);

      for (let y = 0; y < height; y += cell) {
        const v = y / height;
        for (let x = 0; x < width; x += cell) {
          const u = x / width;
          const dx = u - pointerX;
          const dy = v - pointerY;
          const pointerPull = Math.exp(-(dx * dx + dy * dy) * 8) * 0.11;
          const warpedU = u + Math.sin(v * 5.1 + time * 0.8) * 0.075 + dx * pointerPull;
          const warpedV = v + Math.sin(u * 4.3 - time) * 0.09 + dy * pointerPull;
          const waveA = Math.sin(warpedU * 7.2 + Math.sin(warpedV * 4.4 - time) * 1.6 + time * 0.72);
          const waveB = Math.cos((warpedU * 0.8 + warpedV * 1.2) * 8.5 - time * 0.9);
          const waveC = Math.sin(warpedV * 6.3 - Math.cos(warpedU * 3.5 + time * 0.45) * 1.5);
          const fold = waveA * 0.48 + waveB * 0.28 + waveC * 0.24;
          const glow = clamp(0.48 + fold * 0.34 + (0.56 - v) * 0.34);
          const warm = Math.sin(warpedU * 5.6 - warpedV * 3.8 + fold + time * 0.38);
          const darkPocket = Math.exp(-(((u - 0.48 - Math.sin(time * 0.3) * 0.13) ** 2) / 0.075
            + ((v - 0.72 - Math.cos(time * 0.22) * 0.06) ** 2) / 0.12));
          const noise = randomAt(x, y);
          if (noise > 0.68 + glow * 0.23 || darkPocket > 0.87 && noise > 0.18) continue;

          let r = 180 + glow * 65;
          let g = 30 + glow * 74;
          let b = 52 + glow * 90;
          if (warm > 0.28) { r = 255; g = 78 + glow * 135; b = 91 + glow * 130; }
          if (glow > 0.82 && warm < -0.15) { r = 255; g = 212; b = 174; }
          const size = cell * (0.48 + randomAt(x + 3, y + 7) * 0.42);
          const jitterX = (randomAt(x + 9, y + 4) - 0.5) * 0.8;
          const jitterY = (randomAt(x + 5, y + 11) - 0.5) * 0.8;
          context.fillStyle = `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${0.56 + glow * 0.44})`;
          context.fillRect(x + (cell - size) * 0.5 + jitterX, y + (cell - size) * 0.5 + jitterY, size, size);
        }
      }
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    window.addEventListener("pointermove", trackPointer, { passive: true });
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("pointermove", trackPointer);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className={`stipple-gradient ${className}`} />;
}
