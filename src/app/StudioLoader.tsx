"use client";
import dynamic from "next/dynamic";

const Studio = dynamic(() => import("@/studio/Studio"), {
  ssr: false,
  loading: () => (
    <div className="h-screen w-screen grid place-items-center bg-[#0a0c11] text-zinc-300">
      <div className="text-center">
        <div className="w-14 h-14 mx-auto rounded-full bg-gradient-to-br from-amber-400 via-orange-500 to-rose-600 shadow-[0_0_40px_rgba(245,158,11,0.5)] grid place-items-center text-black font-black text-2xl animate-pulse">ف</div>
        <div className="mt-4 font-black tracking-[0.4em]">FALAK</div>
        <div className="text-[11px] text-zinc-500 mt-1">Loading world · simulation · cinema engine…</div>
      </div>
    </div>
  ),
});

export default function StudioLoader() {
  return <Studio />;
}
