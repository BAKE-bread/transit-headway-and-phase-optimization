import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { RotateCcw } from "lucide-react";
import type { EvalOutput, OperatingScenario } from "../evaluator/types";
import { CLASS_STYLE } from "./SchematicView";

interface Props {
  scenario: OperatingScenario;
  evalOut: EvalOutput;
  fillHeight?: boolean;
}

function makeTextSprite(text: string, color = "#172822", bg = "rgba(255,255,255,0.85)"): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 48;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(8, 6, 112, 36, 8);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.font = "bold 22px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 64, 25);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(1.75, 0.65, 1);
  return sp;
}

const DEFAULT_CAM = { yaw: 0.62, pitch: 0.45, radius: 24.5 };

const SpaceTimeCubeView: React.FC<Props> = ({ scenario, evalOut, fillHeight = false }) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const resetCamRef = useRef<(() => void) | null>(null);
  const camStateRef = useRef({ ...DEFAULT_CAM });
  const prevScenarioIdRef = useRef<string>(scenario.meta.id);

  if (prevScenarioIdRef.current !== scenario.meta.id) {
    prevScenarioIdRef.current = scenario.meta.id;
    camStateRef.current = { ...DEFAULT_CAM };
  }

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const getSize = () => ({
      width: Math.max(240, Math.floor(container.clientWidth) || 780),
      height: Math.max(240, Math.floor(container.clientHeight) || 460),
    });
    const initSize = getSize();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#f7faf8");

    const camera = new THREE.PerspectiveCamera(40, initSize.width / initSize.height, 0.1, 200);

    const updateCam = () => {
      const { yaw, pitch, radius } = camStateRef.current;
      camera.position.set(
        radius * Math.cos(pitch) * Math.sin(yaw),
        radius * Math.sin(pitch) + 3.6,
        radius * Math.cos(pitch) * Math.cos(yaw) + 0.5,
      );
      camera.lookAt(0, 3.6, 0.5);
    };
    updateCam();

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(initSize.width, initSize.height);
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const grid = new THREE.GridHelper(18, 18, "#b7c9bf", "#dde7e1");
    scene.add(grid);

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
        new THREE.Vector3(a[0], 0.04, a[1]),
        new THREE.Vector3(b[0], 0.04, b[1]),
      ]);
      scene.add(new THREE.Line(geo, trackMat));
    }

    const maxT = Math.max(20, evalOut.playbackWindow);
    const tToY = (tm: number) => (Math.max(0, Math.min(maxT, tm)) / maxT) * 9.0;

    // Vertical time axis at left edge with tick labels
    const axisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-8.8, 0, 0),
      new THREE.Vector3(-8.8, 9.2, 0),
    ]);
    scene.add(new THREE.Line(axisGeo, new THREE.LineBasicMaterial({ color: "#4b6158" })));
    const tickCount = 4;
    for (let i = 0; i <= tickCount; i++) {
      const tm = Math.round((i / tickCount) * maxT);
      const sp = makeTextSprite(`${tm}m`, "#4b6158", "rgba(247,250,248,0.85)");
      sp.position.set(-9.8, tToY(tm), 0);
      sp.scale.set(1.4, 0.55, 1);
      scene.add(sp);
    }

    // Stations + hub/junction pillars + key station labels
    const pillarGeo = new THREE.CylinderGeometry(0.11, 0.11, 9.0, 12);
    sts.forEach((st, idx) => {
      const p = pos2D.get(st.id);
      if (!p) return;
      const isSpecial = st.roles.includes("hub") || st.roles.includes("junction") || st.roles.includes("turnback");
      const isTerm = st.roles.includes("terminal") || idx === 0 || idx === sts.length - 1;
      if (isSpecial) {
        const mat = new THREE.MeshBasicMaterial({
          color: st.roles.includes("junction") ? "#b45309" : "#1d5e8a",
          transparent: true,
          opacity: 0.24,
        });
        const mesh = new THREE.Mesh(pillarGeo, mat);
        mesh.position.set(p[0], 4.5, p[1]);
        scene.add(mesh);
      }
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(isSpecial ? 0.2 : 0.12, 10, 10),
        new THREE.MeshBasicMaterial({ color: isSpecial ? "#b45309" : "#124f40" }),
      );
      dot.position.set(p[0], 0.08, p[1]);
      scene.add(dot);

      if (isSpecial || isTerm) {
        const lbl = makeTextSprite(st.id, isSpecial ? "#124f40" : "#2f453c");
        lbl.position.set(p[0], -0.45, p[1] + 0.8);
        scene.add(lbl);
      }
    });

    // 3D train trajectories clipped to [0, maxT]
    for (const run of evalOut.trainRuns) {
      const style = CLASS_STYLE[run.serviceClass] ?? CLASS_STYLE.full;
      const pts: THREE.Vector3[] = [];
      const zShift = run.direction === "+" ? -0.16 : 0.16;
      for (const pt of run.points) {
        const p = pos2D.get(pt.station);
        if (!p) continue;
        if (pt.departure < 0 || pt.arrival > maxT) continue;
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

    resetCamRef.current = () => {
      camStateRef.current = { ...DEFAULT_CAM };
      updateCam();
      render();
    };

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
      camStateRef.current.yaw -= (e.clientX - lastX) * 0.008;
      camStateRef.current.pitch = Math.max(0.08, Math.min(1.4, camStateRef.current.pitch + (e.clientY - lastY) * 0.008));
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
      camStateRef.current.radius = Math.max(10, Math.min(40, camStateRef.current.radius + e.deltaY * 0.015));
      updateCam();
      render();
    };

    dom.addEventListener("pointerdown", onDown);
    dom.addEventListener("pointermove", onMove);
    dom.addEventListener("pointerup", onUp);
    dom.addEventListener("wheel", onWheel, { passive: false });

    let rafResize = 0;
    const handleResize = () => {
      if (rafResize) return;
      rafResize = requestAnimationFrame(() => {
        rafResize = 0;
        const { width: w, height: h } = getSize();
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(w, h);
        render();
      });
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleResize) : null;
    ro?.observe(container);
    window.addEventListener("resize", handleResize);

    return () => {
      if (rafResize) cancelAnimationFrame(rafResize);
      ro?.disconnect();
      window.removeEventListener("resize", handleResize);
      dom.removeEventListener("pointerdown", onDown);
      dom.removeEventListener("pointermove", onMove);
      dom.removeEventListener("pointerup", onUp);
      dom.removeEventListener("wheel", onWheel);
      renderer.dispose();
    };
  }, [scenario, evalOut]);

  const usedClasses = Array.from(new Set(evalOut.trainRuns.map((r) => r.serviceClass)));

  return (
    <div
      className={
        fillHeight
          ? "flex h-full min-h-0 flex-col rounded-xl border border-[#ccd8d1] bg-white p-3"
          : "rounded-xl border border-[#ccd8d1] bg-white p-4"
      }
    >
      <div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 leading-normal">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold text-[#172822]">三维时空图</h3>
          <span className="text-xs text-[#4b6158]">底面为线路车站，竖轴为时间，拖拽旋转、滚轮缩放</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {usedClasses.map((cls) => {
            const st = CLASS_STYLE[cls] ?? CLASS_STYLE.full;
            return (
              <span key={cls} className="inline-flex items-center gap-1 text-[#4b6158]">
                <span className="inline-block h-2 w-3 rounded-sm" style={{ backgroundColor: st.color }} />
                {st.label}
              </span>
            );
          })}
          <button
            type="button"
            onClick={() => resetCamRef.current?.()}
            className="inline-flex items-center gap-1 rounded-md border border-[#ccd8d1] px-2 py-1 text-xs font-medium leading-normal text-[#172822] hover:bg-[#f4f6f4]"
          >
            <RotateCcw className="h-3 w-3" />
            重置视角
          </button>
        </div>
      </div>
      <div
        ref={mountRef}
        className={
          fillHeight
            ? "min-h-[260px] w-full flex-1 cursor-grab overflow-hidden rounded-lg border border-[#dce6e0] active:cursor-grabbing"
            : "h-[clamp(420px,62vh,640px)] w-full cursor-grab overflow-hidden rounded-lg border border-[#dce6e0] active:cursor-grabbing"
        }
      />
    </div>
  );
};

export default SpaceTimeCubeView;
