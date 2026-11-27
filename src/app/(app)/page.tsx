import Image from "next/image";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CORE_PRINCIPLE, PILLARS, TAGLINE } from "@/config/brand";
import { MILESTONES, MODULES, type Milestone } from "@/config/modules";
import { Icon } from "@/components/shared/icon";
import { ACCENT_CLASSES } from "@/components/shared/module-accent";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { requirePage } from "@/server/auth/next";
import { openableHrefs } from "@/server/policies/routes";

const ORDER = Object.keys(MILESTONES) as Milestone[];

function earliestMilestone(milestones: Milestone[]): Milestone {
  return [...milestones].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))[0];
}

export default async function HomePage() {
  const actor = await requirePage("app");
  const allowed = new Set(openableHrefs(actor));
  // Only modules this role may open (P-5); a module is shown via its first openable screen.
  const modules = MODULES.map((m) => ({ ...m, routes: m.routes.filter((r) => allowed.has(r.href)) })).filter(
    (m) => m.routes.length,
  );
  return (
    <>
      <section className="hero-band px-4 py-10 sm:px-6 sm:py-14 lg:px-10">
        <div className="mx-auto flex max-w-6xl flex-col gap-6">
          <Image
            src="/brand/logo-white.png"
            alt="BIZmaster Solutions"
            width={220}
            height={72}
            priority
            className="h-auto w-44 sm:w-56"
          />
          <div className="flex flex-col gap-3">
            <p className="text-xs font-semibold tracking-widest text-hero-muted uppercase">{PILLARS.join(" | ")}</p>
            <h1 className="max-w-3xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
              Welcome, {actor.name.split(" ")[0]}. One operating system for every lead, task, client, invoice, renewal
              and record.
            </h1>
            <p className="text-base text-hero-muted">{TAGLINE}</p>
          </div>
          <blockquote className="max-w-3xl rounded-xl border border-hero-foreground/15 bg-hero-foreground/5 px-4 py-3 text-sm leading-relaxed text-hero-foreground sm:text-base">
            {CORE_PRINCIPLE}
          </blockquote>
        </div>
      </section>

      <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-6 lg:px-10">
        <section aria-labelledby="modules-heading" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="modules-heading" className="text-xl font-semibold">
              Modules
            </h2>
            <p className="text-sm text-muted-foreground">
              Each kind of information has exactly one home. Open a module to see what it will hold and when it is
              built.
            </p>
          </div>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {modules.map((m) => {
              const first = m.routes[0];
              const milestone = earliestMilestone(m.routes.map((r) => r.milestone));
              return (
                <li key={m.key}>
                  <Link
                    href={first.href}
                    className={cn(
                      "group flex h-full flex-col gap-3 rounded-lg border border-l-4 border-border bg-card p-5 text-card-foreground transition-colors hover:bg-muted",
                      ACCENT_CLASSES[m.accent].border,
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <Icon name={m.icon} className={cn("size-5", ACCENT_CLASSES[m.accent].icon)} />
                      <span className="font-semibold">{m.label}</span>
                      <span className="ml-auto text-xs text-muted-foreground">{m.chapter}</span>
                    </div>
                    <p className="text-sm text-muted-foreground">{first.purpose}</p>
                    <div className="mt-auto flex items-center justify-between">
                      <Badge variant="outline">From {milestone}</Badge>
                      <ArrowRight
                        aria-hidden="true"
                        className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                      />
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="plan-heading" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="plan-heading" className="text-xl font-semibold">
              Build sequence
            </h2>
            <p className="text-sm text-muted-foreground">
              Milestones follow the blueprint&apos;s 16-week schedule — renewals are pulled forward as the quick win.
            </p>
          </div>
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ORDER.map((id) => (
              <li
                key={id}
                className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-card-foreground"
              >
                <span className="flex h-7 min-w-11 items-center justify-center rounded-lg bg-accent-soft px-2 text-xs font-semibold text-sidebar-accent-foreground">
                  {id}
                </span>
                <span>{MILESTONES[id]}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
