import type { Metadata } from "next";
import Link from "next/link";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { listRecruitment } from "@/server/services/hr/talent";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { Disclosure } from "@/components/shared/disclosure";
import { Card } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/form";
import { StatusBadge, type Tone } from "@/components/ui/status";
import { formatDate } from "@/lib/dates";
import { RecruitmentStep } from "../forms";

export const metadata: Metadata = { title: getRoute("hr.recruitment").route.label };

const STAGE_TONE: Record<string, Tone> = {
  applied: "neutral",
  interview: "info",
  offer: "warning",
  hired: "success",
  rejected: "neutral",
};
const NEXT: Record<string, string[]> = {
  applied: ["interview", "rejected"],
  interview: ["offer", "rejected"],
  offer: ["hired", "rejected"],
  hired: [],
  rejected: [],
};

export default async function RecruitmentPage() {
  const actor = await requirePage("app", "hr.recruitment");
  const roles = await listRecruitment(actor);
  const { route } = getRoute("hr.recruitment");
  return (
    <>
      <PageHeader
        eyebrow="People · Ch.07"
        title={route.label}
        description={route.purpose}
        icon="user-search"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Disclosure title="Open a role" icon="plus" defaultOpen={roles.length === 0}>
          <RecruitmentStep step="open" label="Open role" resetOnSuccess>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Role" htmlFor="rc-title">
                <Input id="rc-title" name="title" required maxLength={120} />
              </Field>
              <Field label="Department" htmlFor="rc-dept">
                <Input id="rc-dept" name="department" required maxLength={80} />
              </Field>
            </div>
          </RecruitmentStep>
        </Disclosure>
        {roles.length === 0 ? (
          <EmptyState icon="user-search" title={route.emptyState.title} nextAction={route.emptyState.nextAction} />
        ) : (
          roles.map((r) => (
            <Card key={r.id}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">{r.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.department} · {r.owner.name} · opened {formatDate(r.openedAt)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge tone={r.status === "open" ? "info" : "neutral"}>
                    {r.status.replace("_", " ")}
                  </StatusBadge>
                  {r.status !== "closed" && (
                    <RecruitmentStep
                      step="status"
                      label={r.status === "open" ? "Put on hold" : "Reopen"}
                      id={r.id}
                      variant="ghost"
                    >
                      <input type="hidden" name="status" value={r.status === "open" ? "on_hold" : "open"} />
                    </RecruitmentStep>
                  )}
                </div>
              </div>
              <ul className="mt-3 flex flex-col gap-3">
                {r.candidates.map((c) => (
                  <li key={c.id} className="flex flex-col gap-2 border-l-2 border-border pl-3 text-sm">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.name}</span>
                      <StatusBadge tone={STAGE_TONE[c.stage]}>{c.stage}</StatusBadge>
                      <span className="text-xs text-muted-foreground">
                        {[c.email, c.phone].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {NEXT[c.stage].map((s) =>
                        s === "offer" ? (
                          <Disclosure key={s} title="Make an offer (Owner approval)" icon="chevron">
                            <RecruitmentStep step="move" label="Send the offer for approval" id={c.id}>
                              <input type="hidden" name="stage" value="offer" />
                              <Field label="Offer" htmlFor={`off-${c.id}`} hint="Role, start date, terms">
                                <Textarea id={`off-${c.id}`} name="offerSummary" required className="min-h-16" />
                              </Field>
                              <Field label="Monthly salary (LKR)" htmlFor={`off-amt-${c.id}`}>
                                <Input id={`off-amt-${c.id}`} name="monthlyOffer" inputMode="decimal" />
                              </Field>
                            </RecruitmentStep>
                          </Disclosure>
                        ) : (
                          <RecruitmentStep
                            key={s}
                            step="move"
                            label={s === "hired" ? "Hired" : s === "rejected" ? "Reject" : "Invite to interview"}
                            id={c.id}
                            variant={s === "rejected" ? "ghost" : "outline"}
                          >
                            <input type="hidden" name="stage" value={s} />
                          </RecruitmentStep>
                        ),
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {r.status === "open" && (
                <Disclosure title="Add a candidate" icon="plus" className="mt-3">
                  <RecruitmentStep step="candidate" label="Add candidate" id={r.id} resetOnSuccess>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <Field label="Name" htmlFor={`cd-n-${r.id}`}>
                        <Input id={`cd-n-${r.id}`} name="name" required maxLength={160} />
                      </Field>
                      <Field label="Email" htmlFor={`cd-e-${r.id}`}>
                        <Input id={`cd-e-${r.id}`} name="email" type="email" />
                      </Field>
                      <Field label="Phone" htmlFor={`cd-p-${r.id}`}>
                        <Input id={`cd-p-${r.id}`} name="phone" type="tel" />
                      </Field>
                    </div>
                  </RecruitmentStep>
                </Disclosure>
              )}
            </Card>
          ))
        )}
        <p className="text-xs text-muted-foreground">
          Hired?{" "}
          <Link href="/hr/employees" className="underline">
            Add them in Employees
          </Link>{" "}
          — the onboarding checklist starts there.
        </p>
      </div>
    </>
  );
}
