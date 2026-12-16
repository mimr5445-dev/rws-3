import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "FALAK · World Simulation & Cinematic Studio",
  description: "Geo-scale 3D worlds, physics simulation, real rigged assets and cinematic production in one engine.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-[#0a0c11] text-zinc-200 antialiased overflow-hidden">{children}</body>
    </html>
  );
}
