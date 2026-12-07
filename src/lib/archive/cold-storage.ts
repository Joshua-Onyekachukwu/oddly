/**
 * Cold-storage client for Convex.
 *
 * Supabase stays the hot store; bulky, rarely-read rows are archived here
 * before deletion so nothing is ever lost — just moved off the metered DB.
 * Server-only: never import from client components.
 */

import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";

const api = anyApi as any;

let client: ConvexHttpClient | null = null;

function getClient(): ConvexHttpClient | null {
  if (client) return client;
  const url = process.env.CONVEX_URL || process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return null;
  client = new ConvexHttpClient(url);
  return client;
}

export interface ArchiveDoc {
  kind: string;
  sourceTable: string;
  sourceId: string;
  archivedAt: string;
  payload: unknown;
}

const BATCH = 50;

/**
 * Archive rows to Convex in batches. Returns counts; throws on failure so
 * callers never delete Supabase rows unless the copy succeeded.
 */
export async function archiveRows(
  kind: string,
  sourceTable: string,
  rows: Record<string, unknown>[]
): Promise<{ inserted: number; skipped: number }> {
  const c = getClient();
  if (!c) throw new Error("CONVEX_URL not configured");

  const docs: ArchiveDoc[] = rows.map((r) => ({
    kind,
    sourceTable,
    sourceId: String(r.id),
    archivedAt: new Date().toISOString(),
    payload: r,
  }));

  let inserted = 0;
  let skipped = 0;
  for (let i = 0; i < docs.length; i += BATCH) {
    const res = await c.mutation(api.archives.ingestBatch, {
      docs: docs.slice(i, i + BATCH),
    });
    inserted += res.inserted;
    skipped += res.skipped;
  }
  return { inserted, skipped };
}
