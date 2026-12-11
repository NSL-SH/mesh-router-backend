import type { NSLRouterData } from "../DataBaseDTO/DataBaseNSLRouter.js";
import type { MongoNslRouterDoc } from "./mongo.js";

/**
 * Conversions between a Firestore `nsl-router` document and its MongoDB copy.
 *
 * Firestore values that are not plain JSON (Timestamp, written by react-admin-firebase
 * on dashboard edits) become Dates in MongoDB. Everything else is copied as is.
 */

function isFirestoreTimestamp(v: unknown): v is { toDate(): Date } {
  return typeof v === "object" && v !== null
    && typeof (v as { toDate?: unknown }).toDate === "function"
    && typeof (v as { seconds?: unknown }).seconds === "number";
}

function convertValue(v: unknown): unknown {
  if (isFirestoreTimestamp(v)) return v.toDate();
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.map(convertValue);
  if (typeof v === "object" && v !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) out[k] = convertValue(val);
    }
    return out;
  }
  return v;
}

/** Firestore document (id + data) → the MongoDB document that replaces its copy. */
export function toMongo(id: string, data: Record<string, unknown>, mirroredAt = new Date()): MongoNslRouterDoc {
  return { ...(convertValue(data) as Record<string, unknown>), _id: id, _mirroredAt: mirroredAt };
}

/** MongoDB document → the data a Firestore read would have returned (without the id). */
export function fromMongo(doc: MongoNslRouterDoc): NSLRouterData {
  const { _id, _mirroredAt, ...data } = doc;
  void _id;
  void _mirroredAt;
  return data as unknown as NSLRouterData;
}

/**
 * A comparable form of a document's data, for store-diff: keys sorted, Timestamps and
 * Dates as ISO strings, mirror bookkeeping fields dropped.
 */
export function canonical(data: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (isFirestoreTimestamp(v)) return v.toDate().toISOString();
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(norm);
    if (typeof v === "object" && v !== null) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) {
        if (k === "_id" || k === "_mirroredAt") continue;
        const val = (v as Record<string, unknown>)[k];
        if (val !== undefined) out[k] = norm(val);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(data));
}
