import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

const MAX_BATCH = 50;

// Bulk-ingest archived rows. Idempotent-ish: callers archive-then-delete,
// and sourceId+kind identifies the row for dedupe checks on re-runs.
export const ingestBatch = mutation({
  args: {
    docs: v.array(
      v.object({
        kind: v.string(),
        sourceTable: v.string(),
        sourceId: v.string(),
        archivedAt: v.string(),
        payload: v.any(),
      })
    ),
  },
  handler: async (ctx, { docs }) => {
    if (docs.length > MAX_BATCH) {
      throw new Error(`batch too large: ${docs.length} > ${MAX_BATCH}`);
    }
    // Skip docs whose (kind, sourceId) already exists — makes retries safe.
    let inserted = 0;
    for (const doc of docs) {
      const existing = await ctx.db
        .query("coldArchive")
        .withIndex("by_kind_source", (q) =>
          q.eq("kind", doc.kind).eq("sourceId", doc.sourceId)
        )
        .first();
      if (existing) continue;
      await ctx.db.insert("coldArchive", doc);
      inserted++;
    }
    return { inserted, skipped: docs.length - inserted };
  },
});

export const countByKind = query({
  args: { kind: v.string() },
  handler: async (ctx, { kind }) => {
    const rows = await ctx.db
      .query("coldArchive")
      .withIndex("by_kind_archived", (q) => q.eq("kind", kind))
      .collect();
    return rows.length;
  },
});
