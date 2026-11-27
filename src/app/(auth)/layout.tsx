import Image from "next/image";
import { CORE_PRINCIPLE, PILLARS, TAGLINE } from "@/config/brand";

/** Sign-in screens: hero band with the core principle (Section 1.1, 4.2). */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:flex-row">
      <section className="hero-band flex flex-col justify-between gap-8 px-6 py-8 sm:px-10 lg:w-1/2 lg:py-12">
        <Image
          src="/brand/logo-white.png"
          alt="BIZmaster Solutions"
          width={200}
          height={65}
          priority
          className="h-auto w-40 sm:w-48"
        />
        <div className="flex max-w-xl flex-col gap-4">
          <p className="text-xs font-semibold tracking-widest text-hero-muted uppercase">{PILLARS.join(" | ")}</p>
          <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">BIZmaster OS</h1>
          <blockquote className="rounded-xl border border-hero-foreground/15 bg-hero-foreground/5 px-4 py-3 text-sm leading-relaxed text-hero-foreground sm:text-base">
            {CORE_PRINCIPLE}
          </blockquote>
        </div>
        <p className="text-sm text-hero-muted">{TAGLINE}</p>
      </section>
      <main id="main" className="flex flex-1 items-start justify-center px-4 py-10 sm:px-6 lg:items-center">
        <div className="w-full max-w-md">{children}</div>
      </main>
    </div>
  );
}
