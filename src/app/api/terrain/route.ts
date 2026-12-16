/**
 * Geo elevation proxy. Streams Terrarium-encoded DEM tiles (AWS Open Data, Mapzen/Tilezen)
 * so the client can decode real-world heights: h = R*256 + G + B/256 - 32768 (meters).
 * Tiles are memoized in-process to keep repeated loads instant.
 */
export const dynamic = "force-dynamic";

const cache = new Map<string, ArrayBuffer>();

export async function GET(req: Request) {
  const u = new URL(req.url);
  const z = Number(u.searchParams.get("z"));
  const x = Number(u.searchParams.get("x"));
  const y = Number(u.searchParams.get("y"));
  if (![z, x, y].every(Number.isFinite) || z < 0 || z > 15) return new Response("bad tile", { status: 400 });
  const key = `${z}/${x}/${y}`;
  let buf = cache.get(key);
  if (!buf) {
    try {
      const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${key}.png`, { cache: "no-store" });
      if (!r.ok) return new Response("upstream error", { status: 502 });
      buf = await r.arrayBuffer();
      if (cache.size > 400) cache.clear();
      cache.set(key, buf);
    } catch {
      return new Response("upstream unreachable", { status: 504 });
    }
  }
  return new Response(buf, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
}
