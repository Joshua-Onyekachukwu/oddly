import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Cold-storage archive for bulky Supabase rows that are rarely read.
// One generic table keeps the schema stable as new archive sources are added.
export default defineSchema({
  coldArchive: defineTable({
    kind: v.string(), // e.g. "settled_prediction", "settlement_event"
    sourceTable: v.string(),
    sourceId: v.string(),
    archivedAt: v.string(), // ISO timestamp of archival
    payload: v.any(), // full row snapshot
  })
    .index("by_kind_source", ["kind", "sourceId"])
    .index("by_kind_archived", ["kind", "archivedAt"]),
});
