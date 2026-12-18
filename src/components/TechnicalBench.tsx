"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Layers, Minus, Pause, Play, Plus, X } from "lucide-react";
import {
  createConvexHttpTransport,
  evaluateAlerts,
  flushOfflineSyncQueue,
  getSiragDb,
  getUnsyncedWeighings,
  runHerdSimulation,
  seedDatabase,
  WeighingStateMachine,
  type AlertRecord,
  type AnimalRecord,
  type HerdSimulationOutput,
  type StationState,
  type WeighingRecord,
} from "@/core";
import {
  CorralSimulationEngine,
  HARDWARE_COMPONENTS,
  type TimelineState,
} from "@/sim3d/CorralSimulationEngine";
import {
  OVERHEAD_ZOOM_MAX,
  OVERHEAD_ZOOM_MIN,
  type OverheadFrame,
} from "@/sim3d/OverheadCamera";
import {
  BovineMotionTracker,
  type TrackerFrameState,
} from "@/vision/bovine-tracker";
import { renderVisionPreview } from "@/vision/yolo-auditor";
import { WorkerYoloAuditor } from "@/vision/yolo-worker-client";
import { ElectricalBlueprintView } from "./ElectricalBlueprintView";
import { HerdAnalyticsView } from "./HerdAnalyticsView";
import { LoadCellChart, type TelemetryPoint } from "./LoadCellChart";

const MAX_CHART_POINTS = 140;
const FUTURE_HEADROOM_FRAMES = 60; // +3 seconds of future scrub headroom past live head

const OUTCOME_LABELS: Record<
  WeighingRecord["audit_status"],
  { label: string; dot: string; text: string }
> = {
  OK: { label: "Válida", dot: "bg-emerald-500", text: "text-emerald-400" },
  DESCARTADA_DOBLE_ANIMAL: {
    label: "Doble animal",
    dot: "bg-red-500",
    text: "text-red-400",
  },
  DESCARTADA_INESTABLE: {
    label: "Inestable",
    dot: "bg-amber-500",
    text: "text-amber-400",
  },
  DESCARTADA_SIN_RFID: {
    label: "Sin RFID",
    dot: "bg-amber-500",
    text: "text-amber-400",
  },
};

function formatSimClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function TechnicalBench() {
  const viewportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const visionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const timelineTrackRef = useRef<HTMLDivElement | null>(null);
  const zoomTrackRef = useRef<HTMLDivElement | null>(null);
  const zoomDraggingRef = useRef(false);

  const engineRef = useRef<CorralSimulationEngine | null>(null);
  const auditorRef = useRef<WorkerYoloAuditor | null>(null);
  const trackerRef = useRef<BovineMotionTracker>(new BovineMotionTracker());
  const stateMachineRef = useRef<WeighingStateMachine>(
    new WeighingStateMachine({ stabilizationWindowMs: 1400 }),
  );
  const latestTrackedRef = useRef<TrackerFrameState | null>(null);
  const consecutiveDoubleFramesRef = useRef(0);
  const latestLoadKgRef = useRef(0);
  const telemetryBufferRef = useRef<TelemetryPoint[]>([]);
  const lastUiSyncPerfRef = useRef(0);
  const lastIdleAuditPerfRef = useRef(0);
  const scrubbingRef = useRef(false);
  const wasPausedBeforeScrubRef = useRef(false);

  const [herdSim, setHerdSim] = useState<HerdSimulationOutput>(() =>
    runHerdSimulation({ animalCount: 100, days: 30, seed: 20260419 }),
  );
  const liveAnimalsRef = useRef<AnimalRecord[]>(herdSim.animals);
  const liveWeighingsRef = useRef<WeighingRecord[]>(herdSim.weighings.slice(-200));
  const liveAlertsRef = useRef<AlertRecord[]>(herdSim.alerts);

  const [workspaceTab, setWorkspaceTab] = useState<"live" | "herd" | "electrical">("live");
  const [isPaused, setIsPaused] = useState(false);
  const [xRayMode, setXRayMode] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [cameraZoom, setCameraZoom] = useState(1.0);
  const [isZooming, setIsZooming] = useState(false);
  const [eventSnapshots, setEventSnapshots] = useState<Record<string, string>>({});
  const [inspectedEvent, setInspectedEvent] = useState<WeighingRecord | null>(null);

  const [timeline, setTimeline] = useState<TimelineState>({
    currentIndex: 0,
    maxIndex: 0,
    currentTimeMs: 0,
    maxTimeMs: 0,
    isLive: true,
    activeCowCount: 0,
  });

  const [visionStatus, setVisionStatus] = useState<"loading" | "ready" | "error">("loading");
  const [visionError, setVisionError] = useState<string | null>(null);
  const [visionInfo, setVisionInfo] = useState<{
    backend: "webgpu" | "wasm";
    inferenceMs: number;
    animalCount: number;
    confidence: number;
    insideRoi: boolean;
  }>({
    backend: "wasm",
    inferenceMs: 0,
    animalCount: 0,
    confidence: 0,
    insideRoi: false,
  });

  const [stationState, setStationState] = useState<StationState>("ESPERA");
  const [stdDevKg, setStdDevKg] = useState<number>(Number.POSITIVE_INFINITY);
  const [detectedRfid, setDetectedRfid] = useState<string | null>(null);
  const [lockedWeightKg, setLockedWeightKg] = useState<number | null>(null);
  const [lastEvent, setLastEvent] = useState<WeighingRecord | null>(null);
  const [telemetryPoints, setTelemetryPoints] = useState<TelemetryPoint[]>([]);
  const [liveEvents, setLiveEvents] = useState<WeighingRecord[]>([]);

  const [dbStats, setDbStats] = useState({
    animals: 0,
    weighings: 0,
    alerts: 0,
    unsynced: 0,
  });
  const [isOffline, setIsOffline] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("Local · Offline");

  useEffect(() => {
    const updateOnline = () => setIsOffline(!navigator.onLine);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  const refreshDbStats = useCallback(async () => {
    try {
      const db = getSiragDb();
      const [animals, weighings, alerts, unsynced] = await Promise.all([
        db.animals.count(),
        db.weighings.count(),
        db.alerts.count(),
        getUnsyncedWeighings(db),
      ]);
      setDbStats({
        animals,
        weighings,
        alerts,
        unsynced: unsynced.length,
      });
    } catch {
      // Restricted browser context
    }
  }, []);

  useEffect(() => {
    let active = true;
    const db = getSiragDb();
    seedDatabase(db, {
      animals: herdSim.animals,
      weighings: herdSim.weighings.slice(-500),
      alerts: herdSim.alerts,
    })
      .then(() => {
        if (active) return refreshDbStats();
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [herdSim, refreshDbStats]);

  const handleRerunSimulation = useCallback(() => {
    const next = runHerdSimulation({
      animalCount: 100,
      days: 30,
      seed: 20260419 + Math.floor(Math.random() * 1000),
    });
    liveAnimalsRef.current = next.animals;
    liveWeighingsRef.current = next.weighings.slice(-200);
    liveAlertsRef.current = next.alerts;
    setHerdSim(next);
  }, []);

  const handleSyncNow = useCallback(async () => {
    setIsSyncing(true);
    try {
      const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
      const transport = convexUrl ? createConvexHttpTransport(convexUrl) : null;
      const res = await flushOfflineSyncQueue(getSiragDb(), { transport });
      await refreshDbStats();

      if (res.status === "synced") {
        setSyncMessage(`Sincronizado (${res.pushedCount})`);
      } else if (res.status === "offline_queued") {
        setSyncMessage(`Offline · ${res.remainingQueue} en cola`);
      } else if (res.status === "no_remote_configured") {
        setSyncMessage(`Local · ${res.remainingQueue} en IndexedDB`);
      } else {
        setSyncMessage("Error de sync");
      }
    } finally {
      setIsSyncing(false);
    }
  }, [refreshDbStats]);

  useEffect(() => {
    const canvas = viewportCanvasRef.current;
    if (!canvas) return;

    let cancelled = false;

    const auditor = new WorkerYoloAuditor({
      modelUrl: "/models/yolo11n.onnx",
      ortWasmPath: "/ort/",
      confidenceThreshold: 0.16,
    });
    auditorRef.current = auditor;

    auditor
      .init()
      .then(() => {
        if (cancelled) return;
        const info = auditor.getInfo();
        setVisionStatus("ready");
        setVisionInfo((prev) => ({ ...prev, backend: info.backend }));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setVisionStatus("error");
        setVisionError(
          err instanceof Error ? err.message : "Error cargando yolo11n.onnx",
        );
      });

    const handleOverheadFrame = (frame: OverheadFrame) => {
      const tracker = trackerRef.current;
      tracker.setRoi(frame.roi);

      // Predict smooth tracked bounding box position at full camera preview cadence (~18 FPS)
      // using real measured YOLO velocity between Worker inference completions
      const predicted = tracker.predict(frame.timestampMs);
      latestTrackedRef.current = predicted;

      const previewCanvas = visionCanvasRef.current;
      if (previewCanvas) {
        renderVisionPreview(
          previewCanvas,
          frame.rgba,
          frame.width,
          frame.height,
          predicted,
          frame.roi,
        );
      }

      if (!auditor.isReady() || auditor.isBusy()) return;

      // Smart ESP32 -> Luckfox NPU wake-up: run continuous back-to-back YOLO in Worker when load >= 20 kg
      // (or while scrubbing), and a light 0.8 Hz idle heartbeat when deck is empty to keep CPU/GPU cool.
      const nowPerf = performance.now();
      const loadActive = latestLoadKgRef.current >= 20;
      if (!loadActive && !scrubbingRef.current && nowPerf - lastIdleAuditPerfRef.current < 1200) {
        return;
      }
      if (!loadActive) {
        lastIdleAuditPerfRef.current = nowPerf;
      }

      const frameCopy = new Uint8ClampedArray(frame.rgba);

      auditor
        .auditFrame(frameCopy, frame.width, frame.height, frame.timestampMs, frame.roi)
        .then((res) => {
          if (cancelled) return;

          // Debounce rare single-frame double-box glitches unless confidence is high (>= 0.28)
          // or confirmed on 2 consecutive YOLO frames
          let effectiveRes = res;
          if (res.audit.animal_count >= 2) {
            consecutiveDoubleFramesRef.current += 1;
            const confirmedDouble =
              consecutiveDoubleFramesRef.current >= 2 || res.audit.confidence >= 0.28;
            if (!confirmedDouble) {
              const topDet = res.detections[0];
              effectiveRes = {
                ...res,
                detections: topDet ? [topDet] : [],
                audit: {
                  animal_count: topDet ? 1 : 0,
                  confidence: topDet ? Math.round(topDet.confidence * 1000) / 1000 : 0,
                  inside_roi: Boolean(topDet?.fullyInsideRoi),
                  timestamp_ms: res.audit.timestamp_ms,
                },
              };
            }
          } else {
            consecutiveDoubleFramesRef.current = 0;
          }

          const tracked = tracker.updateFromYolo(effectiveRes);
          if (latestLoadKgRef.current < 15 && effectiveRes.audit.animal_count === 0) {
            tracker.notifyPlatformUnloaded(effectiveRes.audit.timestamp_ms);
          }
          latestTrackedRef.current = tracked;

          setVisionInfo({
            backend: tracked.backend,
            inferenceMs: res.inferenceMs,
            animalCount: tracked.audit.animal_count,
            confidence: tracked.audit.confidence,
            insideRoi: tracked.audit.inside_roi,
          });
        })
        .catch(() => {});
    };

    const handleTelemetrySample = ({
      sample,
      rfidInRange,
      simTimeMs,
    }: {
      sample: {
        timestamp_ms: number;
        cells_kg: [number, number, number, number];
        total_kg: number;
      };
      rfidInRange: string | null;
      simTimeMs: number;
    }) => {
      latestLoadKgRef.current = sample.total_kg;
      if (sample.total_kg < 15) {
        consecutiveDoubleFramesRef.current = 0;
        trackerRef.current.notifyPlatformUnloaded(simTimeMs);
      }

      const sm = stateMachineRef.current;
      const tracked = latestTrackedRef.current;

      const cameraInput =
        tracked && Math.abs(simTimeMs - tracked.audit.timestamp_ms) < 1600
          ? tracked.audit
          : null;

      const tickRes = sm.tick({
        timestamp_ms: sample.timestamp_ms,
        total_weight_kg: sample.total_kg,
        camera: cameraInput,
        rfid: rfidInRange,
      });

      if (tickRes.emittedEvent) {
        engineRef.current?.setCameraLedStatus(
          tickRes.emittedEvent.audit_status === "OK" ? "ok" : "reject",
        );
      } else if (tickRes.state === "ESPERA") {
        engineRef.current?.setCameraLedStatus("idle");
      } else {
        engineRef.current?.setCameraLedStatus("active");
      }

      if (tickRes.emittedEvent && !scrubbingRef.current) {
        const evt = tickRes.emittedEvent;
        setLastEvent(evt);
        setLockedWeightKg(evt.filtered_weight_kg);
        setLiveEvents((prev) => [evt, ...prev].slice(0, 25));

        // Capture real overhead camera audit frame for Phase 3.4 visual inspection
        if (visionCanvasRef.current) {
          try {
            const snapUrl = visionCanvasRef.current.toDataURL("image/jpeg", 0.72);
            setEventSnapshots((prev) => {
              const next: Record<string, string> = { [evt.id]: snapUrl, ...prev };
              const keys = Object.keys(next);
              if (keys.length > 25) {
                delete next[keys[keys.length - 1]];
              }
              return next;
            });
          } catch {
            // Ignore tainted canvas edge case
          }
        }

        liveWeighingsRef.current = [...liveWeighingsRef.current, evt];
        if (evt.rfid && evt.audit_status === "OK") {
          const evalRes = evaluateAlerts({
            animals: liveAnimalsRef.current,
            weighings: liveWeighingsRef.current,
            existingAlerts: liveAlertsRef.current,
            nowTimestamp: Date.now(),
          });
          liveAnimalsRef.current = evalRes.updatedAnimals;
          if (evalRes.newAlerts.length > 0) {
            liveAlertsRef.current = [...liveAlertsRef.current, ...evalRes.newAlerts];
          }
        }

        const db = getSiragDb();
        db.weighings
          .put(evt)
          .then(() => refreshDbStats())
          .catch(() => {});
      } else if (tickRes.state === "ESPERA" && tickRes.previousState !== "ESPERA") {
        setLockedWeightKg(null);
      }

      // Buffer every exact 20 Hz DSP point; flush to React at ~10 Hz (or immediately on state/event change)
      const nextPt: TelemetryPoint = {
        t: sample.timestamp_ms,
        rawKg: sample.total_kg,
        filteredKg: tickRes.snapshot.currentFilteredKg,
        cells: sample.cells_kg,
      };
      const buf = telemetryBufferRef.current;
      buf.push(nextPt);
      if (buf.length > MAX_CHART_POINTS) {
        buf.splice(0, buf.length - MAX_CHART_POINTS);
      }

      const nowPerf = performance.now();
      const mustSyncUi =
        tickRes.emittedEvent !== null ||
        tickRes.state !== tickRes.previousState ||
        nowPerf - lastUiSyncPerfRef.current >= 95;

      if (mustSyncUi) {
        lastUiSyncPerfRef.current = nowPerf;
        setStationState(tickRes.state);
        setStdDevKg(tickRes.snapshot.currentStdDevKg);
        setDetectedRfid(tickRes.snapshot.detectedRfid);
        setTelemetryPoints([...buf]);
      }
    };

    const engine = new CorralSimulationEngine(canvas, {
      onTelemetrySample: handleTelemetrySample,
      onOverheadFrame: handleOverheadFrame,
      onTimelineChange: (t) => {
        if (!cancelled) setTimeline(t);
      },
    });
    engineRef.current = engine;

    return () => {
      cancelled = true;
      engine.dispose();
      engineRef.current = null;
      void auditor.dispose();
      auditorRef.current = null;
    };
  }, [refreshDbStats]);

  useEffect(() => {
    if (workspaceTab === "live") {
      requestAnimationFrame(() => engineRef.current?.resize());
    }
  }, [workspaceTab]);

  // Same button toggles Play / Pause
  const handleTogglePlayPause = () => {
    const engine = engineRef.current;
    if (!engine) return;

    if (isPaused) {
      setIsPaused(false);
      engine.setPaused(false);
    } else {
      setIsPaused(true);
      engine.setPaused(true);
    }
  };

  // Instant + / - persistent herd control
  const handleAddCow = () => {
    engineRef.current?.addCow();
  };

  const handleRemoveCow = () => {
    engineRef.current?.removeCow();
  };

  const handleToggleXRay = () => {
    const next = !xRayMode;
    setXRayMode(next);
    engineRef.current?.setXRayMode(next);
    if (next) {
      engineRef.current?.setCameraPreset("hardware");
    } else {
      engineRef.current?.setCameraPreset("perspective");
    }
    requestAnimationFrame(() => engineRef.current?.resize());
  };

  // Minimalist pointer-driven timeline scrubber (left = past, right past live = future)
  const scrubFromClientX = useCallback(
    (clientX: number) => {
      const track = timelineTrackRef.current;
      const engine = engineRef.current;
      if (!track || !engine) return;

      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));

      // Present sits at 85% of the track so the rightmost 15% lets you smoothly scrub into the future
      const presentRatio = 0.85;
      const recordedMax = Math.max(1, timeline.maxIndex);

      if (ratio <= presentRatio) {
        const idx = Math.round((ratio / presentRatio) * recordedMax);
        engine.seekTimeline(idx);
      } else {
        const futureFrac = (ratio - presentRatio) / (1 - presentRatio);
        const extraSteps = Math.max(1, Math.round(futureFrac * FUTURE_HEADROOM_FRAMES * 0.25));
        engine.seekTimeline(recordedMax + extraSteps);
      }
    },
    [timeline.maxIndex],
  );

  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingRef.current = true;
    setIsScrubbing(true);
    wasPausedBeforeScrubRef.current = isPaused;
    if (!isPaused) {
      engineRef.current?.setPaused(true);
      setIsPaused(true);
    }
    scrubFromClientX(e.clientX);
  };

  const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubFromClientX(e.clientX);
  };

  const handleTimelinePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    scrubbingRef.current = false;
    setIsScrubbing(false);
    // If user wasn't paused before dragging and ended at live head, keep flowing seamlessly
    if (!wasPausedBeforeScrubRef.current && engineRef.current) {
      engineRef.current.setPaused(false);
      setIsPaused(false);
    }
  };

  const handleJumpLive = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seekTimeline(timeline.maxIndex);
    engine.setPaused(false);
    setIsPaused(false);
  };

  // Minimalist optical lens vertical zoom rail (drag up = zoom in, drag down = zoom out, double tap = 1.0x)
  const applyZoomFromClientY = useCallback((clientY: number) => {
    const track = zoomTrackRef.current;
    const engine = engineRef.current;
    if (!track || !engine) return;

    const rect = track.getBoundingClientRect();
    // Top of rail = max zoom (2.4x), bottom of rail = min zoom (0.65x)
    const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    let targetZoom = OVERHEAD_ZOOM_MIN + ratio * (OVERHEAD_ZOOM_MAX - OVERHEAD_ZOOM_MIN);
    // Gentle magnetic detent at native 1.0x optical focal length
    if (Math.abs(targetZoom - 1.0) < 0.045) {
      targetZoom = 1.0;
    }
    const applied = engine.setOverheadZoom(targetZoom);
    setCameraZoom(applied);
  }, []);

  const handleZoomPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    zoomDraggingRef.current = true;
    setIsZooming(true);
    applyZoomFromClientY(e.clientY);
  };

  const handleZoomPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!zoomDraggingRef.current) return;
    applyZoomFromClientY(e.clientY);
  };

  const handleZoomPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!zoomDraggingRef.current) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    zoomDraggingRef.current = false;
    setIsZooming(false);
  };

  const handleZoomReset = () => {
    const applied = engineRef.current?.setOverheadZoom(1.0) ?? 1.0;
    setCameraZoom(applied);
  };

  const zoomRatio =
    (cameraZoom - OVERHEAD_ZOOM_MIN) / (OVERHEAD_ZOOM_MAX - OVERHEAD_ZOOM_MIN);
  const native1xRatio =
    (1.0 - OVERHEAD_ZOOM_MIN) / (OVERHEAD_ZOOM_MAX - OVERHEAD_ZOOM_MIN);

  const latestCells = telemetryPoints[telemetryPoints.length - 1]?.cells ?? [0, 0, 0, 0];

  // Visual scrubber thumb position: present maps to 85% so there's clean breathing room toward the future
  const recordedRatio =
    timeline.maxIndex > 0 ? timeline.currentIndex / timeline.maxIndex : 1;
  const thumbPct = Math.min(96, Math.max(0, recordedRatio * 85));
  const deltaBehindSec = (timeline.maxTimeMs - timeline.currentTimeMs) / 1000;

  const visionVerdict =
    visionStatus !== "ready"
      ? { label: "Cargando modelo...", dot: "bg-[#666666]", text: "text-[#888888]" }
      : visionInfo.animalCount >= 2
        ? {
            label: `${visionInfo.animalCount} animales · Descartar`,
            dot: "bg-red-500",
            text: "text-red-400",
          }
        : visionInfo.animalCount === 1
          ? {
              label: `1 animal en zona · ${(visionInfo.confidence * 100).toFixed(0)}%`,
              dot: "bg-emerald-500",
              text: "text-emerald-400",
            }
          : {
              label: "Zona despejada",
              dot: "bg-[#525252]",
              text: "text-[#888888]",
            };

  return (
    <div className="flex min-h-screen flex-col bg-black text-[#ededed] lg:h-screen lg:overflow-hidden">
      {/* Top 48px Header */}
      <header className="shrink-0 border-b border-[#1f1f1f] bg-black">
        <div className="mx-auto flex h-12 max-w-[1600px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3 sm:gap-5">
            <span className="shrink-0 whitespace-nowrap text-xs font-semibold tracking-[-0.02em] text-white sm:text-sm">
              S.I.R.A.G. v2
            </span>

            <nav className="flex items-center gap-0.5 sm:gap-1">
              <button
                onClick={() => setWorkspaceTab("live")}
                className={`relative whitespace-nowrap px-2 py-3.5 text-xs font-medium transition sm:px-2.5 ${
                  workspaceTab === "live"
                    ? "text-white"
                    : "text-[#777777] hover:text-[#ededed]"
                }`}
              >
                Estación
                {workspaceTab === "live" && (
                  <span className="absolute right-2 bottom-0 left-2 h-[2px] bg-white sm:right-2.5 sm:left-2.5" />
                )}
              </button>

              <button
                onClick={() => setWorkspaceTab("herd")}
                className={`relative flex items-center gap-1.5 whitespace-nowrap px-2 py-3.5 text-xs font-medium transition sm:px-2.5 ${
                  workspaceTab === "herd"
                    ? "text-white"
                    : "text-[#777777] hover:text-[#ededed]"
                }`}
              >
                Rodeo
                <span className="rounded-full bg-[#1a1a1a] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1aa]">
                  {herdSim.alerts.length}
                </span>
                {workspaceTab === "herd" && (
                  <span className="absolute right-2 bottom-0 left-2 h-[2px] bg-white sm:right-2.5 sm:left-2.5" />
                )}
              </button>

              <button
                onClick={() => setWorkspaceTab("electrical")}
                className={`relative whitespace-nowrap px-2 py-3.5 text-xs font-medium transition sm:px-2.5 ${
                  workspaceTab === "electrical"
                    ? "text-white"
                    : "text-[#777777] hover:text-[#ededed]"
                }`}
              >
                Electrical
                {workspaceTab === "electrical" && (
                  <span className="absolute right-2 bottom-0 left-2 h-[2px] bg-white sm:right-2.5 sm:left-2.5" />
                )}
              </button>
            </nav>
          </div>

          <div className="hidden shrink-0 items-center gap-3 text-[11px] text-[#777777] sm:flex">
            <span className="flex items-center gap-1.5 whitespace-nowrap font-mono">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  visionStatus === "ready"
                    ? "bg-emerald-500"
                    : visionStatus === "error"
                      ? "bg-red-500"
                      : "bg-amber-400 animate-pulse"
                }`}
              />
              {visionStatus === "ready"
                ? `YOLO11n · ${visionInfo.backend.toUpperCase()}`
                : "YOLO11n"}
            </span>
            {isOffline && (
              <span className="whitespace-nowrap text-amber-400">Offline</span>
            )}
          </div>
        </div>
      </header>

      {/* LIVE STATION WORKSPACE */}
      <div
        className={
          workspaceTab === "live"
            ? "flex min-h-0 flex-1 flex-col"
            : "hidden"
        }
      >
        {/* Ultra-Clean Minimalist Control Strip: Play/Pausa · - N + Vacas · Timeline · Rayos X */}
        <div className="shrink-0 border-b border-[#1f1f1f] bg-[#050505]">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-5">
            <div className="flex items-center gap-2">
              {/* Play / Pause */}
              <button
                onClick={handleTogglePlayPause}
                className="flex h-8 items-center gap-1.5 rounded-md bg-white px-3 text-xs font-medium text-black transition hover:bg-[#e5e5e5]"
              >
                {isPaused ? (
                  <>
                    <Play className="h-3 w-3 fill-current" />
                    Play
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3 fill-current" />
                    Pausa
                  </>
                )}
              </button>

              {/* Persistent Cow Counter (- N +) */}
              <div className="flex h-8 items-center overflow-hidden rounded-md border border-[#222222] bg-black">
                <button
                  onClick={handleRemoveCow}
                  disabled={timeline.activeCowCount === 0}
                  aria-label="Quitar vaca"
                  className="flex h-full w-8 items-center justify-center text-[#a1a1aa] transition hover:bg-[#141414] hover:text-white disabled:opacity-30"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <div className="flex h-full min-w-[68px] items-center justify-center gap-1.5 border-x border-[#1a1a1a] px-2.5 text-xs">
                  <span className="font-mono font-medium text-white tabular-nums">
                    {timeline.activeCowCount}
                  </span>
                  <span className="text-[11px] text-[#777777]">
                    {timeline.activeCowCount === 1 ? "vaca" : "vacas"}
                  </span>
                </div>
                <button
                  onClick={handleAddCow}
                  aria-label="Agregar vaca"
                  className="flex h-full w-8 items-center justify-center text-[#a1a1aa] transition hover:bg-[#141414] hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Whisper-Clean Interactive Timeline Scrubber (Past <-> Present <-> Future) */}
            <div className="order-3 flex w-full items-center gap-3 md:order-2 md:max-w-md md:flex-1">
              <span className="w-10 shrink-0 font-mono text-[10px] text-[#666666] tabular-nums">
                {formatSimClock(timeline.currentTimeMs)}
              </span>

              <div
                ref={timelineTrackRef}
                onPointerDown={handleTimelinePointerDown}
                onPointerMove={handleTimelinePointerMove}
                onPointerUp={handleTimelinePointerUp}
                onPointerCancel={handleTimelinePointerUp}
                role="slider"
                aria-label="Línea de tiempo"
                aria-valuemin={0}
                aria-valuemax={Math.max(1, timeline.maxIndex)}
                aria-valuenow={timeline.currentIndex}
                className="group relative flex h-6 flex-1 cursor-ew-resize touch-none items-center select-none"
              >
                {/* Hairline base rail */}
                <div className="relative h-[2px] w-full rounded-full bg-[#1e1e1e]">
                  {/* Future extension subtle dashed zone (85%..100%) */}
                  <div className="absolute top-0 right-0 h-full w-[15%] rounded-r-full bg-white/[0.06]" />
                  {/* Present tick hairline at 85% */}
                  <div className="absolute top-1/2 left-[85%] h-2 w-[1px] -translate-y-1/2 bg-[#3a3a3a]" />
                  {/* Active elapsed progress fill */}
                  <div
                    className="h-full rounded-full bg-white/80 transition-[width] duration-75"
                    style={{ width: `${thumbPct}%` }}
                  />
                </div>

                {/* Precision minimal thumb */}
                <div
                  className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-transform duration-100 ${
                    isScrubbing
                      ? "h-3 w-3 scale-110"
                      : "h-2.5 w-2.5 group-hover:scale-125"
                  }`}
                  style={{ left: `${thumbPct}%` }}
                />
              </div>

              {deltaBehindSec > 0.3 ? (
                <button
                  onClick={handleJumpLive}
                  className="w-14 shrink-0 text-right font-mono text-[10px] text-[#a1a1aa] tabular-nums transition hover:text-white"
                  title="Volver al presente"
                >
                  -{deltaBehindSec.toFixed(1)}s
                </button>
              ) : (
                <span className="flex w-14 shrink-0 items-center justify-end gap-1 font-mono text-[10px] text-[#666666]">
                  <span className="h-1.5 w-1.5 rounded-full bg-white/60" />
                  LIVE
                </span>
              )}
            </div>

            {/* Single Secondary Control: Rayos X */}
            <div className="order-2 md:order-3">
              <button
                onClick={handleToggleXRay}
                className={`flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition ${
                  xRayMode
                    ? "border-white bg-white text-black"
                    : "border-[#222222] bg-black text-[#ededed] hover:border-[#444444]"
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                Rayos X
              </button>
            </div>
          </div>
        </div>

        {/* Full-Height Above-The-Fold Commercial Workbench */}
        <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col lg:flex-row lg:overflow-hidden">
          {/* LEFT STAGE: 3D Station + Unified Bottom Dock */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:border-r lg:border-[#1f1f1f]">
            <div className="relative h-[350px] min-h-[320px] w-full overflow-hidden bg-[#b8d4ec] lg:h-auto lg:min-h-[380px] lg:flex-1">
              <canvas
                ref={viewportCanvasRef}
                className="absolute inset-0 block h-full w-full cursor-grab active:cursor-grabbing"
              />
            </div>

            {xRayMode ? (
              <div className="shrink-0 border-t border-[#1f1f1f] bg-[#080808] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-white">
                    Arquitectura interna · Estación S.I.R.A.G. v2
                  </span>
                  <span className="font-mono text-[11px] text-[#888888] tabular-nums">
                    Celdas: {latestCells.map((c, i) => `C${i + 1} ${c.toFixed(0)}kg`).join(" · ")}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
                  {HARDWARE_COMPONENTS.map((comp) => (
                    <div
                      key={comp.id}
                      className="rounded-md border border-[#1a1a1a] bg-black p-3"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: comp.color }}
                        />
                        <span className="text-[11px] font-medium text-white">
                          {comp.label}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-[#777777]">
                        {comp.spec}
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-[#888888]">
                        {comp.role}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="shrink-0">
                <LoadCellChart
                  points={telemetryPoints}
                  state={stationState}
                  stdDevKg={stdDevKg}
                  detectedRfid={detectedRfid}
                  lockedWeightKg={lockedWeightKg}
                  lastEvent={lastEvent}
                  isPaused={isPaused}
                />
              </div>
            )}
          </div>

          {/* RIGHT INSPECTION RAIL */}
          <aside className="flex min-h-0 w-full shrink-0 flex-col bg-[#050505] lg:w-[376px] lg:overflow-hidden">
            <div className="shrink-0 border-b border-[#1f1f1f] p-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-medium text-white">Visión cenital · YOLO11n</span>
                <span className="font-mono text-[10px] text-[#666666] tabular-nums">
                  {visionInfo.inferenceMs > 0 ? `${visionInfo.inferenceMs.toFixed(0)} ms` : "640×480"}
                </span>
              </div>

              <div className="group/cam relative aspect-[4/3] w-full overflow-hidden rounded-md border border-[#1f1f1f] bg-black">
                <canvas
                  ref={visionCanvasRef}
                  className="h-full w-full object-contain"
                />

                {/* Minimalist vertical optical zoom rail (Leica / Pro Camera HUD) */}
                {visionStatus === "ready" && (
                  <div
                    onDoubleClick={handleZoomReset}
                    title="Arrastrá para zoom óptico · Doble clic para 1.0×"
                    className={`absolute top-1/2 right-2 z-10 flex -translate-y-1/2 flex-col items-center gap-1.5 rounded-full border border-white/10 bg-black/50 px-1.5 py-2 backdrop-blur-sm transition-opacity duration-150 select-none ${
                      isZooming || Math.abs(cameraZoom - 1.0) > 0.02
                        ? "opacity-100"
                        : "opacity-65 hover:opacity-100"
                    }`}
                  >
                    <span className="font-mono text-[8px] leading-none font-medium tracking-tight text-white/90 tabular-nums">
                      {cameraZoom.toFixed(1)}×
                    </span>

                    <div
                      ref={zoomTrackRef}
                      onPointerDown={handleZoomPointerDown}
                      onPointerMove={handleZoomPointerMove}
                      onPointerUp={handleZoomPointerUp}
                      onPointerCancel={handleZoomPointerUp}
                      role="slider"
                      aria-label="Zoom óptico de cámara"
                      aria-valuemin={OVERHEAD_ZOOM_MIN}
                      aria-valuemax={OVERHEAD_ZOOM_MAX}
                      aria-valuenow={cameraZoom}
                      className="relative flex h-24 w-4 cursor-ns-resize touch-none items-center justify-center"
                    >
                      {/* Hairline optical rail */}
                      <div className="h-full w-[1px] rounded-full bg-white/25" />

                      {/* Subtle optical lens scale ticks */}
                      {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                        <span
                          key={tick}
                          className="pointer-events-none absolute left-1/2 h-[1px] w-1.5 -translate-x-1/2 bg-white/30"
                          style={{ bottom: `${tick * 100}%` }}
                        />
                      ))}

                      {/* 1.0x native focal-length detent tick */}
                      <span
                        className="pointer-events-none absolute left-1/2 h-[1px] w-2.5 -translate-x-1/2 bg-white/60"
                        style={{ bottom: `${native1xRatio * 100}%` }}
                      />

                      {/* Active lens indicator bar */}
                      <span
                        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 translate-y-1/2 rounded-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.75)] transition-[width,height] duration-75 ${
                          isZooming ? "h-[3px] w-3.5" : "h-[2px] w-3"
                        }`}
                        style={{ bottom: `${zoomRatio * 100}%` }}
                      />
                    </div>

                    <span className="font-mono text-[7px] leading-none text-white/45">
                      {cameraZoom > 1.02 ? "T" : cameraZoom < 0.98 ? "W" : "1×"}
                    </span>
                  </div>
                )}

                {visionStatus === "loading" && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/80 text-xs text-[#888888]">
                    Cargando yolo11n.onnx...
                  </div>
                )}
                {visionStatus === "error" && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/90 p-4 text-center text-xs text-red-400">
                    {visionError}
                  </div>
                )}
              </div>

              <div className="mt-2.5 flex items-center justify-between rounded border border-[#1a1a1a] bg-[#0a0a0a] px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${visionVerdict.dot}`} />
                  <span className={`font-medium ${visionVerdict.text}`}>
                    {visionVerdict.label}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-[#555555]">
                  {visionInfo.backend.toUpperCase()}
                </span>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col p-4">
              <div className="mb-2 flex shrink-0 items-center justify-between text-xs">
                <span className="font-medium text-white">Pasadas registradas</span>
                <span className="font-mono text-[11px] text-[#666666] tabular-nums">
                  {liveEvents.length}
                </span>
              </div>

              {liveEvents.length === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-md border border-dashed border-[#1c1c1c] py-8 text-xs text-[#666666]">
                  Esperando primera pasada...
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-[#1f1f1f] bg-[#0a0a0a]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 border-b border-[#1a1a1a] bg-[#0a0a0a] text-[10px] text-[#666666]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Estado</th>
                        <th className="px-2 py-2 font-medium">Caravana</th>
                        <th className="px-3 py-2 text-right font-medium">Peso</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#141414]">
                      {liveEvents.map((evt) => {
                        const meta = OUTCOME_LABELS[evt.audit_status];
                        const hasPhoto = Boolean(eventSnapshots[evt.id]);
                        return (
                          <tr
                            key={evt.id}
                            onClick={() => setInspectedEvent(evt)}
                            className="cursor-pointer transition hover:bg-[#111111]"
                            title="Ver foto de auditoría cenital"
                          >
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5">
                                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} />
                                <span className={`font-medium ${meta.text}`}>
                                  {meta.label}
                                </span>
                                {hasPhoto && (
                                  <Camera className="h-3 w-3 text-[#525252]" />
                                )}
                              </div>
                            </td>
                            <td className="px-2 py-2 font-mono text-[10px] text-[#888888] tabular-nums">
                              {evt.rfid ? evt.rfid.slice(-7) : "—"}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-medium text-white tabular-nums">
                              {evt.filtered_weight_kg !== null
                                ? `${evt.filtered_weight_kg.toFixed(1)} kg`
                                : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>

      {/* HERD MANAGEMENT WORKSPACE */}
      {workspaceTab === "herd" && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <HerdAnalyticsView
            sim={herdSim}
            liveWeighings={liveEvents}
            dbStats={dbStats}
            syncMessage={syncMessage}
            isSyncing={isSyncing}
            onRerunSimulation={handleRerunSimulation}
            onSyncNow={() => void handleSyncNow()}
          />
        </div>
      )}

      {/* ELECTRICAL 3D HARDWARE STUDIO WORKSPACE */}
      {workspaceTab === "electrical" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <ElectricalBlueprintView />
        </div>
      )}

      {/* Phase 3.4 Overhead Audit Snapshot Modal */}
      {inspectedEvent && (
        <div
          onClick={() => setInspectedEvent(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-lg border border-[#242424] bg-[#080808] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#1a1a1a] px-4 py-3">
              <div className="flex items-center gap-2">
                <span
                  className={`h-2 w-2 rounded-full ${OUTCOME_LABELS[inspectedEvent.audit_status].dot}`}
                />
                <span className="text-xs font-semibold text-white">
                  Auditoría de pasada · {OUTCOME_LABELS[inspectedEvent.audit_status].label}
                </span>
              </div>
              <button
                onClick={() => setInspectedEvent(null)}
                aria-label="Cerrar auditoría"
                className="flex h-7 w-7 items-center justify-center rounded-md border border-[#1f1f1f] text-[#888888] hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="p-4">
              {eventSnapshots[inspectedEvent.id] ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={eventSnapshots[inspectedEvent.id]}
                  alt="Captura cenital de auditoría"
                  className="aspect-[4/3] w-full rounded-md border border-[#1f1f1f] bg-black object-contain"
                />
              ) : (
                <div className="flex aspect-[4/3] items-center justify-center rounded-md border border-dashed border-[#1f1f1f] text-xs text-[#666666]">
                  Sin captura disponible para esta pasada.
                </div>
              )}

              <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
                <div className="rounded border border-[#1a1a1a] bg-black p-2.5">
                  <div className="text-[10px] text-[#666666]">Peso</div>
                  <div className="mt-0.5 font-semibold text-white">
                    {inspectedEvent.filtered_weight_kg !== null
                      ? `${inspectedEvent.filtered_weight_kg.toFixed(1)} kg`
                      : "—"}
                  </div>
                </div>
                <div className="rounded border border-[#1a1a1a] bg-black p-2.5">
                  <div className="text-[10px] text-[#666666]">Estabilidad</div>
                  <div className="mt-0.5 font-semibold text-emerald-400">
                    {inspectedEvent.std_dev_kg !== null && inspectedEvent.std_dev_kg !== undefined
                      ? `±${inspectedEvent.std_dev_kg.toFixed(2)} kg`
                      : "—"}
                  </div>
                </div>
                <div className="rounded border border-[#1a1a1a] bg-black p-2.5">
                  <div className="text-[10px] text-[#666666]">Cámara YOLO</div>
                  <div className="mt-0.5 font-semibold text-white">
                    {inspectedEvent.camera_animal_count} anim.
                  </div>
                </div>
              </div>

              <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-[#737373]">
                <span>Caravana SNIG: {inspectedEvent.rfid ?? "No detectada"}</span>
                <span>
                  Conf. {(inspectedEvent.camera_confidence * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
