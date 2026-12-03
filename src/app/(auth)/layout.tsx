import Image from "next/image";
import { CalendarClock, LayoutDashboard, ShieldCheck, Wallet } from "lucide-react";
import { COMPANY, CORE_PRINCIPLE, PILLARS, TAGLINE } from "@/config/brand";

const HIGHLIGHTS = [
  {
    icon: LayoutDashboard,
    title: "Today's priorities at a glance",
    text: "Tasks, approvals, deals and renewals that need you — on one screen.",
  },
  { icon: CalendarClock, title: "Nothing slips", text: "Every open item has an owner, a next action and a due date." },
  { icon: Wallet, title: "Money in view", text: "Invoices, payments and cash flow, from proposal to paid." },
  {
    icon: ShieldCheck,
    title: "Secure by default",
    text: "Two-factor sign-in, role-based access and a full audit trail.",
  },
];

/** Sign-in screens (login, two-factor, password change): brand panel with the core principle (1.1, 4.2) + the form. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:flex-row">
      <section className="hero-band relative flex flex-col gap-6 overflow-hidden px-6 py-6 sm:px-10 sm:py-8 lg:w-[46%] lg:justify-between lg:py-12 xl:px-16">
        {/* Decorative brand mark, as on printed documents. */}
        <Image
          src="/Picture1.png"
          alt=""
          aria-hidden="true"
          width={464}
          height={548}
          className="pointer-events-none absolute -right-24 -bottom-24 hidden w-[26rem] opacity-10 select-none lg:block"
        />
        <Image
          src="/brand/logo-white.png"
          alt="BIZmaster Solutions"
          width={200}
          height={65}
          priority
          className="relative h-auto w-36 sm:w-44"
        />
        <div className="relative flex max-w-xl flex-col gap-5">
          <p className="text-xs font-semibold tracking-widest text-hero-muted uppercase">{PILLARS.join(" · ")}</p>
          <div className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-4xl">BIZmaster OS</h1>
            <p className="text-sm text-hero-muted sm:text-base">
              One place to run sales, delivery, finance and people — the way BIZmaster works.
            </p>
          </div>
          <ul className="hidden gap-4 lg:grid xl:grid-cols-2">
            {HIGHLIGHTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-hero-foreground/10 ring-1 ring-hero-foreground/15">
                  <Icon aria-hidden="true" className="size-4" />
                </span>
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{title}</span>
                  <span className="text-xs leading-relaxed text-hero-muted">{text}</span>
                </span>
              </li>
            ))}
          </ul>
          <blockquote className="rounded-xl border border-hero-foreground/15 bg-hero-foreground/5 px-4 py-3 text-sm leading-relaxed text-hero-foreground">
            “{CORE_PRINCIPLE}”
          </blockquote>
        </div>
        <p className="relative hidden text-sm text-hero-muted lg:block">
          {TAGLINE} <span aria-hidden="true">·</span> © {new Date().getFullYear()} {COMPANY}
        </p>
      </section>
      <main id="main" className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-10 sm:px-6">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 sm:p-8">{children}</div>
        <p className="text-center text-xs text-muted-foreground lg:hidden">
          {TAGLINE} · © {new Date().getFullYear()} {COMPANY}
        </p>
      </main>
    </div>
  );
}
