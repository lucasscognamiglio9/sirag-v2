import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  animals: defineTable({
    rfid: v.string(),
    lot_id: v.string(),
    entry_weight_kg: v.number(),
    target_weight_kg: v.number(),
    status: v.union(
      v.literal("ACTIVO"),
      v.literal("ALERTA_SALUD"),
      v.literal("LISTO_FAENA"),
    ),
    last_weight_kg: v.optional(v.union(v.number(), v.null())),
    last_seen_at: v.optional(v.union(v.number(), v.null())),
    gdp_7d_kg: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_rfid", ["rfid"])
    .index("by_lot", ["lot_id"])
    .index("by_status", ["status"]),

  weighings: defineTable({
    id: v.string(),
    timestamp: v.number(),
    rfid: v.union(v.string(), v.null()),
    raw_samples_kg: v.array(v.number()),
    filtered_weight_kg: v.union(v.number(), v.null()),
    camera_animal_count: v.number(),
    camera_confidence: v.number(),
    audit_status: v.union(
      v.literal("OK"),
      v.literal("DESCARTADA_DOBLE_ANIMAL"),
      v.literal("DESCARTADA_INESTABLE"),
      v.literal("DESCARTADA_SIN_RFID"),
    ),
    stabilization_ms: v.optional(v.union(v.number(), v.null())),
    std_dev_kg: v.optional(v.union(v.number(), v.null())),
  })
    .index("by_event_id", ["id"])
    .index("by_rfid_time", ["rfid", "timestamp"])
    .index("by_timestamp", ["timestamp"])
    .index("by_audit_status", ["audit_status"]),

  alerts: defineTable({
    id: v.string(),
    rfid: v.string(),
    lot_id: v.optional(v.string()),
    created_at: v.number(),
    severity: v.union(v.literal("ALTA"), v.literal("MEDIA"), v.literal("INFO")),
    type: v.union(
      v.literal("AUSENCIA_AGUA_36H"),
      v.literal("CAIDA_PESO_3D"),
      v.literal("LOTE_LISTO_FAENA"),
    ),
    resolved: v.boolean(),
    message: v.optional(v.string()),
  })
    .index("by_alert_id", ["id"])
    .index("by_rfid", ["rfid"])
    .index("by_type_resolved", ["type", "resolved"])
    .index("by_created_at", ["created_at"]),
});
