"use client";

import { cn } from "@/lib/utils";
import React, { useEffect, useRef } from "react";
import * as THREE from "three";

type DottedSurfaceProps = Omit<React.ComponentProps<"div">, "ref"> & {
  size?: number;
  opacity?: number;
  sizeAttenuation?: boolean;
  vertexColors?: boolean;
  color?: THREE.ColorRepresentation;
};

export function DottedSurface({
  className,
  size = 7,
  opacity = 0.76,
  sizeAttenuation = true,
  vertexColors = true,
  color = "#b8a5ff",
  style,
  ...props
}: DottedSurfaceProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const separation = 150;
    const amountX = 40;
    const amountY = 60;
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x101116, 1500, 6200);

    const rect = container.getBoundingClientRect();
    const camera = new THREE.PerspectiveCamera(
      60,
      Math.max(rect.width, 1) / Math.max(rect.height, 1),
      1,
      10000,
    );
    camera.position.set(0, 355, 1220);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(scene.fog.color, 0);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.appendChild(renderer.domElement);

    const positions: number[] = [];
    const colors: number[] = [];
    const pointColor = new THREE.Color(color);
    const geometry = new THREE.BufferGeometry();

    for (let ix = 0; ix < amountX; ix++) {
      for (let iy = 0; iy < amountY; iy++) {
        positions.push(
          ix * separation - (amountX * separation) / 2,
          0,
          iy * separation - (amountY * separation) / 2,
        );
        colors.push(pointColor.r, pointColor.g, pointColor.b);
      }
    }

    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

    const material = new THREE.PointsMaterial({
      size,
      vertexColors,
      color: vertexColors ? undefined : pointColor,
      transparent: true,
      opacity,
      sizeAttenuation,
      depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    scene.add(points);

    let count = 0;
    let animationId = 0;
    const animate = () => {
      animationId = window.requestAnimationFrame(animate);
      const positionAttribute = geometry.attributes.position;
      const positions = positionAttribute.array as Float32Array;
      let index = 0;

      for (let ix = 0; ix < amountX; ix++) {
        for (let iy = 0; iy < amountY; iy++) {
          const vertex = index * 3;
          positions[vertex + 1] =
            Math.sin((ix + count) * 0.3) * 50 + Math.sin((iy + count) * 0.5) * 50;
          index++;
        }
      }

      positionAttribute.needsUpdate = true;
      renderer.render(scene, camera);
      count += 0.1;
    };

    const resize = () => {
      const bounds = container.getBoundingClientRect();
      const width = Math.max(1, bounds.width);
      const height = Math.max(1, bounds.height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    const resizeObserver = new ResizeObserver(resize);

    resizeObserver.observe(container);
    resize();
    animate();

    return () => {
      resizeObserver.disconnect();
      window.cancelAnimationFrame(animationId);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [color, opacity, size, sizeAttenuation, vertexColors]);

  return (
    <div
      ref={containerRef}
      className={cn("dotted-surface", className)}
      style={style}
      {...props}
    />
  );
}

export default DottedSurface;
