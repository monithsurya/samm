"use client";

import { useEffect, useRef } from "react";

/*
 * Black Hole shader, adapted from Shadeon v1.0.0.
 * Copyright (c) 2026 Shadeon
 * Source: https://shadeon-chi.vercel.app/shaders/black-hole
 * Licensed under the MIT License.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 */

const VERTEX_SHADER = `
attribute vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = String.raw`#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform float u_time;       // seconds, already scaled by speed
uniform vec2 u_resolution;  // canvas size in pixels
uniform vec3 u_color1;
uniform vec3 u_color2;
uniform vec3 u_color3;
uniform vec3 u_color4;
uniform float u_scale;
uniform float u_intensity;
uniform float u_seed;
uniform float u_tilt;
uniform float u_x;
uniform float u_y;

float hash21(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1379, 0.2137, 0.1731));
  q += dot(q, q.yzx + 31.73);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    sum += amp * noise(p);
    p = turn * p * 2.03 + 11.7;
    amp *= 0.5;
  }
  return sum / 0.9375;
}

vec2 seedOffset(float seed) {
  return vec2(fract(seed * 0.1731), fract(seed * 0.2913)) * 64.0;
}

vec3 dither(vec3 color) {
  return color + (hash21(gl_FragCoord.xy) - 0.5) / 255.0;
}

// Units: the Schwarzschild radius is 1 (horizon r = 1, photon sphere 1.5,
// shadow radius 2.6, innermost stable orbit 3).
const float R_IN = 3.0;
const float R_OUT = 16.0;
const float CAM_DIST = 26.0;
const float B_CRIT = 2.598;

// Colour of gas by heat: deep brown, orange, peach, cream.
vec3 ramp(float h) {
  vec3 c = mix(u_color2 * 0.3, u_color2, smoothstep(0.0, 0.22, h));
  c = mix(c, u_color3, smoothstep(0.18, 0.55, h));
  return mix(c, u_color4, smoothstep(0.5, 1.05, h));
}

// Light given off where a ray crosses the disk, and how opaque the gas is.
// order counts earlier crossings: images that wrapped around the hole are dimmer.
vec4 disk(vec3 hit, vec3 dir, vec2 offset, float order) {
  float r = length(hit.xz);
  if (r < R_IN || r > R_OUT) return vec4(0.0);
  // differential rotation: inner gas turns faster, all of it slowly
  float phi = atan(hit.z, hit.x) - u_time * 0.32 * pow(R_IN / r, 1.5);
  vec2 ring = vec2(cos(phi), sin(phi));
  // turbulence bends the orbits, so lanes wander instead of forming circles
  float rw = r + (fbm(ring * 2.1 + vec2(r * 0.45, 0.0) + offset) - 0.5) * 0.9;
  // lanes: bright and dark bands in radius, with gaps
  float lanes = smoothstep(0.28, 0.78, fbm(vec2(rw * 2.4, ring.x * 0.8 + ring.y * 0.6) + offset * 1.3));
  // fibres: very fine in radius, long along the orbit
  float rf = rw + (noise(ring * 6.0 + vec2(rw * 2.0, 0.0) - offset) - 0.5) * 0.35;
  float f1 = noise(vec2(rf * 24.0, ring.x * 3.2) + offset);
  float f2 = noise(vec2(rf * 24.0 + 9.1, ring.y * 3.2) - offset);
  float fibre = mix(f1, f2, ring.y * ring.y);
  float grain = noise(vec2(rw * 58.0, ring.x * 3.3 + ring.y * 2.1) + offset * 3.0);
  // uneven clumps riding the flow
  float clump = fbm(ring * 4.2 + vec2(rw * 0.9, -rw * 0.5) + offset * 1.7);
  float dens = (0.18 + 1.0 * lanes) * (0.5 + 0.85 * clump) * (0.55 + 0.6 * fibre + 0.3 * grain);

  // Doppler beaming: gas moving toward the eye is brighter and hotter
  vec3 tang = normalize(vec3(-hit.z, 0.0, hit.x));
  float beta = min(sqrt(0.5 / r), 0.55);
  float gamma = inversesqrt(1.0 - beta * beta);
  float dop = 1.0 / (gamma * (1.0 - beta * dot(tang, -dir)));
  float beam = mix(1.0, dop * dop * dop, 0.75);

  float heat = pow(R_IN / r, 1.6);
  float edges = smoothstep(R_IN, R_IN + 0.5, r) * (1.0 - smoothstep(R_OUT * 0.35, R_OUT, r));
  float fade = order < 0.5 ? 1.0 : (order < 1.5 ? 0.8 : 0.3);
  float light = heat * dens * beam * edges * fade;
  vec3 col = ramp(clamp(pow(heat, 0.55) * dop * (0.7 + 0.4 * dens), 0.0, 1.2));
  float alpha = clamp(light * 1.5, 0.0, 0.9) * edges;
  return vec4(col * light * 2.6, alpha);
}

void main() {
  vec2 res = u_resolution;
  vec2 p = (gl_FragCoord.xy - 0.5 * res) / res.y;
  // where the hole sits on screen (x, y are offsets from the frame centre)
  vec2 hole = vec2(u_x * res.x / res.y, u_y);
  vec2 q = p - hole;
  // the disk runs diagonally across the frame, rising to the right
  float roll = -0.32;
  q = mat2(cos(roll), sin(roll), -sin(roll), cos(roll)) * q;
  // screen to impact parameter: the shadow (radius 2.6) spans 0.37 of the height
  float lens = 7.0 / u_scale;

  float el = radians(u_tilt);
  vec3 cam = CAM_DIST * vec3(0.0, sin(el), cos(el));
  vec3 fwd = -normalize(cam);
  vec3 right = normalize(cross(fwd, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(right, fwd);
  vec3 dir = normalize(fwd + (q.x * right + q.y * up) * lens / CAM_DIST);

  vec3 x = cam;
  vec3 v = dir;
  vec3 hv = cross(x, v);
  float h2 = dot(hv, hv);
  float b = sqrt(h2);
  vec2 offset = seedOffset(u_seed);

  vec3 col = vec3(0.0);
  float alpha = 0.0;
  float order = 0.0;
  // closest approach to the hot inner ring of gas, for the bloom
  float haze = 1e3;

  // Out here gravity barely bends the ray: jump straight to the sphere that
  // holds the disk. Rays that miss it see only empty space.
  float reach = R_OUT + 2.0;
  float bq = dot(x, v);
  float disc = bq * bq - (dot(x, x) - reach * reach);
  if (disc > 0.0) {
    x += v * max(-bq - sqrt(disc), 0.0);
    for (int i = 0; i < 240; i++) {
      float r = length(x);
      // short steps only near the photon sphere, where paths curl
      float dt = clamp(r * mix(0.07, 0.16, smoothstep(2.0, 5.0, r)), 0.02, 2.0);
      float r2 = r * r;
      vec3 acc = -1.5 * h2 * x / (r2 * r2 * r);
      vec3 nv = v + acc * dt;
      vec3 nx = x + nv * dt;
      // a soft glow of hot gas just above and below the disk
      if (abs(nx.y) < 2.5) {
        float rr = length(nx.xz);
        float k = R_IN / max(rr, R_IN);
        float near = exp(-abs(nx.y) * 1.8) * smoothstep(R_OUT, R_IN, rr) * smoothstep(R_IN * 0.7, R_IN * 1.5, rr);
        col += (1.0 - alpha) * u_color3 * near * k * sqrt(k) * 0.045 * dt;
      }
      // crossing the disk plane: add what the disk shows there
      if (x.y * nx.y < 0.0) {
        vec3 hit = mix(x, nx, x.y / (x.y - nx.y));
        vec4 d = disk(hit, normalize(nv), offset, order);
        col += (1.0 - alpha) * d.rgb;
        alpha += (1.0 - alpha) * d.a;
        order += 1.0;
      }
      haze = min(haze, length(vec2(length(nx.xz) - R_IN * 1.5, nx.y * 1.6)));
      x = nx;
      v = nv;
      if (r < 1.02 || alpha > 0.995) break;
      if (r > reach && dot(x, v) > 0.0) break;
    }
  }

  // The photon ring: light that skimmed the photon sphere. Soft, a little
  // uneven, brighter on the side whose gas moves toward the eye, and bleeding
  // into the shadow instead of stopping at a hard edge.
  float dr = b - B_CRIT;
  float around = atan(q.y, q.x);
  float uneven = 0.55 + 0.9 * noise(vec2(around * 4.0, 1.7) + offset) * noise(vec2(around * 9.0, 4.1) - offset);
  // the approaching gas is on the right of the hole
  float side = 0.3 + 0.7 * clamp(q.x / max(length(q), 1e-3) * 0.8 + 0.45, 0.0, 1.0);
  float ring = exp(-abs(dr) * 12.0) * 0.22 + exp(-max(dr, 0.0) * 2.4) * 0.05 * step(0.0, dr);
  float bleed = exp(min(dr, 0.0) * 2.4) * step(dr, 0.0);
  col += (1.0 - alpha * 0.7) * u_color4 * (ring * uneven * side + bleed * 0.05);

  // Bloom: light scattered off the hot inner gas fills the space around it,
  // so the band, the arc over the top and the one underneath glow.
  // Rays that fall into the hole keep only a trace of it, so the shadow stays dark.
  float inShadow = smoothstep(0.0, -0.35, dr);
  col += u_color3 * (exp(-haze * 0.9) * 0.11 + exp(-haze * 0.3) * 0.022) * (1.0 - alpha * 0.5) * (1.0 - 0.85 * inShadow);

  // A hue-preserving filmic curve: the core stays cream with detail, the gas
  // keeps its colour, and the brightest light drifts toward the core colour.
  col *= u_intensity * 4.5;
  float peak = max(max(col.r, col.g), max(col.b, 1e-4));
  vec3 mapped = col * ((1.0 - exp(-peak * 1.25)) / peak);
  mapped = mix(mapped, u_color4 * (1.0 - exp(-peak * 1.25)), smoothstep(0.5, 3.5, peak) * 0.65);
  mapped += u_color1;
  // Deepen the shadow and lift the illuminated disk for a punchier image.
  mapped = clamp((mapped - 0.28) * 1.45 + 0.28, 0.0, 1.0);
  gl_FragColor = vec4(dither(clamp(mapped, 0.0, 1.0)), 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function colorVector(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16);
  return new Float32Array([
    ((value >> 16) & 255) / 255,
    ((value >> 8) & 255) / 255,
    (value & 255) / 255,
  ]);
}

export default function BlackHoleShader({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!gl) return;

    const vertex = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vertex || !fragment) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.bindAttribLocation(program, 0, "a_position");
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.useProgram(program);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const locations = {
      resolution: gl.getUniformLocation(program, "u_resolution"),
      time: gl.getUniformLocation(program, "u_time"),
      color1: gl.getUniformLocation(program, "u_color1"),
      color2: gl.getUniformLocation(program, "u_color2"),
      color3: gl.getUniformLocation(program, "u_color3"),
      color4: gl.getUniformLocation(program, "u_color4"),
      scale: gl.getUniformLocation(program, "u_scale"),
      intensity: gl.getUniformLocation(program, "u_intensity"),
      seed: gl.getUniformLocation(program, "u_seed"),
      tilt: gl.getUniformLocation(program, "u_tilt"),
      x: gl.getUniformLocation(program, "u_x"),
      y: gl.getUniformLocation(program, "u_y"),
    };

    const colors = ["#000000", "#6e1e08", "#e0662a", "#ffd9a8"].map(colorVector);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let frame = 0;
    let visible = false;
    let startedAt = 0;
    let disposed = false;

    const draw = (elapsed: number) => {
      if (disposed) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      let width = Math.max(1, Math.round(rect.width * dpr));
      let height = Math.max(1, Math.round(rect.height * dpr));
      const pixelLimit = 520_000;
      if (width * height > pixelLimit) {
        const fit = Math.sqrt(pixelLimit / (width * height));
        width = Math.max(1, Math.round(width * fit));
        height = Math.max(1, Math.round(height * fit));
      }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }

      gl.useProgram(program);
      gl.uniform2f(locations.resolution, width, height);
      gl.uniform1f(locations.time, elapsed * 0.65);
      gl.uniform3fv(locations.color1, colors[0]);
      gl.uniform3fv(locations.color2, colors[1]);
      gl.uniform3fv(locations.color3, colors[2]);
      gl.uniform3fv(locations.color4, colors[3]);
      // Pull the disk back slightly so the full-screen composition has more breathing room.
      gl.uniform1f(locations.scale, 1.5);
      gl.uniform1f(locations.intensity, 1.45);
      gl.uniform1f(locations.seed, 0.42);
      gl.uniform1f(locations.tilt, 12);
      gl.uniform1f(locations.x, 0.12);
      gl.uniform1f(locations.y, 0.04);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const animate = (now: number) => {
      if (disposed || !visible || document.hidden || reducedMotion) return;
      if (!startedAt) startedAt = now;
      draw((now - startedAt) / 1000);
      frame = window.requestAnimationFrame(animate);
    };
    const start = () => {
      if (disposed || !visible || document.hidden) return;
      if (reducedMotion) {
        draw(3.2);
        return;
      }
      if (!frame) frame = window.requestAnimationFrame(animate);
    };
    const stop = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) start();
      else stop();
    }, { rootMargin: "120px" });
    observer.observe(canvas);
    const onVisibilityChange = () => document.hidden ? stop() : start();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
