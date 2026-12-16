import { NextResponse } from "next/server";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

export async function GET() {
  const rows = await db
    .select({ id: projects.id, name: projects.name, thumbnail: projects.thumbnail, updatedAt: projects.updatedAt })
    .from(projects)
    .orderBy(desc(projects.updatedAt));
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  const body = await req.json();
  if (!body?.data || typeof body.data !== "object") {
    return NextResponse.json({ error: "data required" }, { status: 400 });
  }
  const name = String(body.name || body.data.name || "Untitled");
  const [row] = await db
    .insert(projects)
    .values({ name, data: body.data, thumbnail: body.thumbnail ?? null })
    .returning({ id: projects.id, name: projects.name });
  return NextResponse.json(row);
}
