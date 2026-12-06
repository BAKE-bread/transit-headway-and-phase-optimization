import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";
import { CLASS_STYLE } from "./SchematicView";
import { t } from "../locales";

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
}

const SpaceTimeCubeView: React.FC<Props> = ({ scenario, evalOut }) => {
  const mountRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 780;
    const height = 400;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#f7faf8");

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 200);
    let yaw = 0.65;
    let pitch = 0.45;
    let radius = 22;

    const updateCam = () => {
      camera.position.set(
        radius * Math.cos(pitch) * Math.sin(yaw),
        radius * Math.sin(pitch) + 4,
        radius * Math.cos(pitch) * Math.cos(yaw),
      );
      camera.lookAt(0, 4, 0);
    };
    updateCam();

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // Subtle ground grid
    const grid = new THREE.GridHelper(18, 18, "#b7c9bf", "#dde7e1");
    scene.add(grid);

    // Map stations onto XZ ground plane (linear along X, Y-branch splitting along +/- Z)
    const sts = scenario.infrastructure.stations;
    const pos2D = new Map<string, [number, number]>();
    if (scenario.infrastructure.topology_type === "y_branch") {
      const jIdx = sts.findIndex((s) => s.roles.includes("junction"));
      const trunkN = jIdx >= 0 ? jIdx + 1 : 11;
      for (let i = 0; i < trunkN; i++) {
        pos2D.set(sts[i].id, [-8 + (i / Math.max(1, trunkN - 1)) * 10, 0]);
      }
      const rest = sts.slice(trunkN);
      const half = Math.ceil(rest.length / 2);
      rest.slice(0, half).forEach((s, i) => {
        const f = (i + 1) / Math.max(1, half);
        pos2D.set(s.id, [2 + f * 6, -f * 4.5]);
      });
      rest.slice(half).forEach((s, i) => {
        const f = (i + 1) / Math.max(1, rest.length - half);
        pos2D.set(s.id, [2 + f * 6, f * 4.5]);
      });
    } else {
      sts.forEach((s, i) => {
        const x = sts.length > 1 ? -8 + (i / (sts.length - 1)) * 16 : 0;
        pos2D.set(s.id, [x, 0]);
      });
    }

    // Ground track segments
    const trackMat = new THREE.LineBasicMaterial({ color: "#124f40" });
    for (const seg of scenario.infrastructure.segments) {
      const a = pos2D.get(seg.from);
      const b = pos2D.get(seg.to);
      if (!a || !b) continue;
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(a[0], 0.03, a[1]),
        new THREE.Vector3(b[0], 0.03, b[1]),
      ]);
      scene.add(new THREE.Line(geo, trackMat));
    }

    // Time scaling onto Y axis [0, 9]
    const allT = evalOut.trainRuns.flatMap((r) => r.points.map((p) => p.departure));
    const maxT = Math.max(20, ...allT);
    const tToY = (tm: number) => (tm / maxT) * 9.0;

    // Hub / junction vertical translucent time pillars
    const pillarGeo = new THREE.CylinderGeometry(0.11, 0.11, 9.2, 12);
    for (const st of sts) {
      const p = pos2D.get(st.id);
      if (!p) continue;
      const isSpecial = st.roles.includes("hub") || st.roles.includes("junction") || st.roles.includes("turnback");
      if (isSpecial) {
        const mat = new THREE.MeshBasicMaterial({
          color: st.roles.includes("junction") ? "#b45309" : "#1d5e8a",
          transparent: true,
          opacity: 0.25,
        });
        const mesh = new THREE.Mesh(pillarGeo, mat);
        mesh.position.set(p[0], 4.6, p[1]);
        scene.add(mesh);
      }
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(isSpecial ? 0.2 : 0.12, 10, 10),
        new THREE.MeshBasicMaterial({ color: isSpecial ? "#b45309" : "#124f40" }),
      );
      dot.position.set(p[0], 0.08, p[1]);
      scene.add(dot);
    }

    // 3D train trajectories (X, Z = space, Y = time)
    for (const run of evalOut.trainRuns) {
      const style = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
      const pts: THREE.Vector3[] = [];
      const zShift = run.direction === "+" ? -0.15 : 0.15;
      for (const pt of run.points) {
        const p = pos2D.get(pt.station);
        if (!p) continue;
        pts.push(new THREE.Vector3(p[0], tToY(pt.arrival), p[1] + zShift));
        if (Math.abs(pt.departure - pt.arrival) > 0.05) {
          pts.push(new THREE.Vector3(p[0], tToY(pt.departure), p[1] + zShift));
        }
      }
      if (pts.length >= 2) {
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineBasicMaterial({ color: style.color });
        scene.add(new THREE.Line(geo, mat));
      }
    }

    const render = () => renderer.render(scene, camera);
    render();

    // Pointer-drag orbit + wheel zoom
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const dom = renderer.domElement;
    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      dom.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      yaw -= (e.clientX - lastX) * 0.008;
      pitch = Math.max(0.08, Math.min(1.4, pitch + (e.clientY - lastY) * 0.008));
      lastX = e.clientX;
      lastY = e.clientY;
      updateCam();
      render();
    };
    const onUp = () => {
      dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      radius = Math.max(10, Math.min(40, radius + e.deltaY * 0.015));
      updateCam();
      render();
    };

    dom.addEventListener("pointerdown", onDown);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("wheel", onWheel);
      renderer.dispose();
    };
  }, [scenario, evalOut]);

  return (
    <div className="rounded-xl border border-[#ccd8d1] bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-[#172822]">{t("views.cubeTitle")}</h3>
        <span className="text-xs text-[#4b6158]">半透明竖柱为枢纽/分叉站时间轴 · 滚轮缩放</span>
      </div>
      <div ref={mountRef} className="h-[400px] w-full cursor-grab overflow-hidden rounded-lg border border-[#dce6e0] active:cursor-grabbing" />
    </div>
  );
};

export default SpaceTimeCubeView;
