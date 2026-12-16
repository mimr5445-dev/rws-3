import { NextResponse } from "next/server";
import { db } from "@/db";
import { assets } from "@/db/schema";
import { desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await db
    .select({ id: assets.id, name: assets.name, kind: assets.kind, mime: assets.mime, size: assets.size, meta: assets.meta, createdAt: assets.createdAt })
    .from(assets)
    .orderBy(desc(assets.createdAt));
  return NextResponse.json(rows);
}

/** Multipart upload: fields `file`, `kind`, optional `meta` (JSON from client-side asset analysis). */
export async function POST(req: Request) {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "file required" }, { status: 400 });
  if (file.size > 60 * 1024 * 1024) return NextResponse.json({ error: "file too large (60MB max)" }, { status: 413 });
  const kind = String(form.get("kind") || "prop");
  let meta: unknown = null;
  try {
    meta = form.get("meta") ? JSON.parse(String(form.get("meta"))) : null;
  } catch {
    meta = null;
  }
  const buf = Buffer.from(await file.arrayBuffer());
  const [row] = await db
    .insert(assets)
    .values({ name: file.name, kind, mime: file.type || "application/octet-stream", size: buf.length, meta, data: buf })
    .returning({ id: assets.id, name: assets.name, kind: assets.kind });
  return NextResponse.json(row);
}
