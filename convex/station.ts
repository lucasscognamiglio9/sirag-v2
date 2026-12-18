import { mutationGeneric as mutation, queryGeneric as query } from "convex/server";
import { v } from "convex/values";

const animalStatusValidator = v.union(
  v.literal("ACTIVO"),
  v.literal("ALERTA_SALUD"),
  v.literal("LISTO_FAENA"),
);

const auditStatusValidator = v.union(
  v.literal("OK"),
  v.literal("DESCARTADA_DOBLE_ANIMAL"),
  v.literal("DESCARTADA_INESTABLE"),
  v.literal("DESCARTADA_SIN_RFID"),
);

const alertSeverityValidator = v.union(
  v.literal("ALTA"),
  v.literal("MEDIA"),
  v.literal("INFO"),
);

const alertTypeValidator = v.union(
  v.literal("AUSENCIA_AGUA_36H"),
  v.literal("CAIDA_PESO_3D"),
  v.literal("LOTE_LISTO_FAENA"),
);

export const upsertAnimals = mutation({
  args: {
    animals: v.array(
      v.object({
        rfid: v.string(),
        lot_id: v.string(),
        entry_weight_kg: v.number(),
        target_weight_kg: v.number(),
        status: animalStatusValidator,
        last_weight_kg: v.optional(v.union(v.number(), v.null())),
        last_seen_at: v.optional(v.union(v.number(), v.null())),
        gdp_7d_kg: v.optional(v.union(v.number(), v.null())),
      }),
    ),
  },
  handler: async (ctx, args) => {
    let upserted = 0;
    for (const animal of args.animals) {
      const existing = await ctx.db
        .query("animals")
        .withIndex("by_rfid", (q) => q.eq("rfid", animal.rfid))
        .unique();

      if (existing) {
        await ctx.db.patch(existing._id, animal);
      } else {
        await ctx.db.insert("animals", animal);
      }
      upserted += 1;
    }
    return { upserted };
  },
});

export const ingestWeighingBatch = mutation({
  args: {
    weighings: v.array(
      v.object({
        id: v.string(),
        timestamp: v.number(),
        rfid: v.union(v.string(), v.null()),
        raw_samples_kg: v.array(v.number()),
        filtered_weight_kg: v.union(v.number(), v.null()),
        camera_animal_count: v.number(),
        camera_confidence: v.number(),
        audit_status: auditStatusValidator,
        stabilization_ms: v.optional(v.union(v.number(), v.null())),
        std_dev_kg: v.optional(v.union(v.number(), v.null())),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const syncedIds: string[] = [];
    for (const w of args.weighings) {
      const existing = await ctx.db
        .query("weighings")
        .withIndex("by_event_id", (q) => q.eq("id", w.id))
        .unique();

      if (!existing) {
        await ctx.db.insert("weighings", w);
      }
      syncedIds.push(w.id);
    }
    return { syncedIds };
  },
});

export const upsertAlerts = mutation({
  args: {
    alerts: v.array(
      v.object({
        id: v.string(),
        rfid: v.string(),
        lot_id: v.optional(v.string()),
        created_at: v.number(),
        severity: alertSeverityValidator,
        type: alertTypeValidator,
        resolved: v.boolean(),
        message: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    let upserted = 0;
    for (const alert of args.alerts) {
      const existing = await ctx.db
        .query("alerts")
        .withIndex("by_alert_id", (q) => q.eq("id", alert.id))
        .unique();

      if (existing) {
        await ctx.db.patch(existing._id, alert);
      } else {
        await ctx.db.insert("alerts", alert);
      }
      upserted += 1;
    }
    return { upserted };
  },
});

export const resolveAlert = mutation({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("alerts")
      .withIndex("by_alert_id", (q) => q.eq("id", args.id))
      .unique();
    if (!existing) return { found: false };
    await ctx.db.patch(existing._id, { resolved: true });
    return { found: true };
  },
});

export const getStationOverview = query({
  args: {},
  handler: async (ctx) => {
    const [animals, recentWeighings, activeAlerts] = await Promise.all([
      ctx.db.query("animals").collect(),
      ctx.db.query("weighings").withIndex("by_timestamp").order("desc").take(50),
      ctx.db
        .query("alerts")
        .withIndex("by_created_at")
        .order("desc")
        .filter((q) => q.eq(q.field("resolved"), false))
        .take(50),
    ]);

    return { animals, recentWeighings, activeAlerts };
  },
});
