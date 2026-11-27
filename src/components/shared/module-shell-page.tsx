import { CORE_PRINCIPLE } from "@/config/brand";
import { MILESTONES, getRoute } from "@/config/modules";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { ACCENT_CLASSES } from "@/components/shared/module-accent";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { requirePage } from "@/server/auth/next";

/**
 * Empty module shell (Section 0 step 4). The screen exists in navigation with
 * its purpose, empty state and the milestone that builds it — no fake data and
 * no half-built controls.
 */
export async function ModuleShellPage({ routeKey }: { routeKey: string }) {
  // Not-yet-built screens are still access-controlled (11.1): a Sales user gets 403 on /hr.
  await requirePage("app", routeKey);
  const { route, module } = getRoute(routeKey);
  const accent = module?.accent ?? "brand";

  return (
    <>
      <PageHeader
        eyebrow={module ? `${module.label} · ${module.chapter}` : "Lifecycle · Ch.14"}
        title={route.label}
        description={route.purpose}
        icon={route.icon}
        accent={accent}
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <EmptyState icon={route.icon} title={route.emptyState.title} nextAction={route.emptyState.nextAction}>
          <p className="text-xs text-muted-foreground italic">{CORE_PRINCIPLE}</p>
        </EmptyState>

        <section
          aria-labelledby={`${route.key}-plan`}
          className={cn(
            "flex flex-col gap-3 rounded-lg border border-l-4 border-border bg-card p-5 text-card-foreground",
            ACCENT_CLASSES[accent].border,
          )}
        >
          <h2 id={`${route.key}-plan`} className="text-sm font-semibold">
            Build plan
          </h2>
          <p className="text-sm text-muted-foreground">
            Built in <span className="font-medium text-foreground">{route.milestone}</span> ·{" "}
            {MILESTONES[route.milestone]}
          </p>
          <ul className="flex flex-wrap gap-2" aria-label="Requirements delivered on this screen">
            {route.requirements.map((id) => (
              <li key={id}>
                <Badge variant="outline">{id}</Badge>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
