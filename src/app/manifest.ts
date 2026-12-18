import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "S.I.R.A.G. v2 — Estación Autónoma de Pesaje Bovino",
    short_name: "S.I.R.A.G. v2",
    description:
      "Simulador 3D Walk-over Weighing, Visión Cenital ONNX YOLO11n y Motor de Pesaje Offline-First",
    start_url: "/",
    display: "standalone",
    background_color: "#090b0f",
    theme_color: "#090b0f",
  };
}
