import Image from "next/image";
import { GalleryCorridor } from "@/components/gallery-corridor";

export default function Home() {
  return (
    <main id="main" className="relative h-[100svh] min-h-[36rem] overflow-hidden bg-black text-fg">
      <h1 className="sr-only">Y — Organizational Change Intelligence</h1>
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between px-5 pt-5 md:px-8 md:pt-7">
        <a href="#main" aria-label="Y home" className="pointer-events-auto flex items-center gap-2 font-semibold tracking-tight">
          <Image src="/y-logo.svg" alt="" aria-hidden width={36} height={28} className="shrink-0 object-contain" />
        </a>
      </header>
      <GalleryCorridor className="h-full w-full bg-black text-fg" />
    </main>
  );
}
