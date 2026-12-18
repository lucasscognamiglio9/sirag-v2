export type AnimalStatus = "ACTIVO" | "ALERTA_SALUD" | "LISTO_FAENA";

export type AuditStatus =
  | "OK"
  | "DESCARTADA_DOBLE_ANIMAL"
  | "DESCARTADA_INESTABLE"
  | "DESCARTADA_SIN_RFID";

export type AlertSeverity = "ALTA" | "MEDIA" | "INFO";

export type AlertType =
  | "AUSENCIA_AGUA_36H"
  | "CAIDA_PESO_3D"
  | "LOTE_LISTO_FAENA";

export interface AnimalRecord {
  rfid: string; // PK, ISO 11784/5 e.g. "8580001045921"
  lot_id: string;
  entry_weight_kg: number;
  target_weight_kg: number;
  status: AnimalStatus;
  last_weight_kg?: number | null;
  last_seen_at?: number | null;
  gdp_7d_kg?: number | null;
}

export interface WeighingRecord {
  id: string;
  timestamp: number; // epoch ms
  rfid: string | null;
  raw_samples_kg: number[]; // 20 Hz summed samples
  filtered_weight_kg: number | null;
  camera_animal_count: number;
  camera_confidence: number;
  audit_status: AuditStatus;
  stabilization_ms?: number | null;
  std_dev_kg?: number | null;
  synced?: boolean;
}

export interface AlertRecord {
  id: string;
  rfid: string;
  lot_id?: string;
  created_at: number; // epoch ms
  severity: AlertSeverity;
  type: AlertType;
  resolved: boolean;
  message?: string;
}

export interface FourCellSample {
  timestamp_ms: number;
  cells_kg: [number, number, number, number]; // FL, FR, RL, RR (0..1000 kg each)
  total_kg: number;
}

export interface CameraAuditInput {
  animal_count: number;
  confidence: number;
  inside_roi: boolean;
  timestamp_ms: number;
}

export type StationState =
  | "ESPERA"
  | "PESO_DETECTADO"
  | "AUDITORIA_CAMARA"
  | "ESTABILIZACION_Y_RFID"
  | "GUARDAR";
