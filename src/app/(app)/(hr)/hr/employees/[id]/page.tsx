import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/server/auth/next";
import { ForbiddenError, NotFoundError } from "@/server/errors";
import { employeeOptions, getEmployee } from "@/server/services/hr/employees";
import { salaryHistory } from "@/server/services/hr/compensation";
import { offboardingView } from "@/server/services/hr/offboarding";
import { activeUserOptions } from "@/server/services/users";
import { PageHeader } from "@/components/shared/page-header";
import { Disclosure } from "@/components/shared/disclosure";
import { Card, CardHeader } from "@/components/ui/card";
import { Callout, StatusBadge, dueTone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatDate } from "@/lib/dates";
import { formatMoney } from "@/lib/money";
import { toDateKey } from "@/lib/workdays";
import {
  DocumentForm,
  EmployeeForm,
  EmployeeStep,
  ExitForm,
  ReassignForm,
  RevealButton,
  ReviewForm,
  SalaryForm,
  TrainingForm,
} from "../../forms";

export const metadata: Metadata = { title: "Employee" };

export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePage("app", "hr.employee");
  const { id } = await params;
  let data;
  try {
    data = await getEmployee(actor, id);
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) notFound();
    throw e;
  }
  const { employee: e, sensitive, manager, linkedUser, tasks, canManage, canSeeSalary } = data;
  const today = toDateKey(new Date(), TIME_ZONE);
  const [salary, offboarding, options, users] = await Promise.all([
    canSeeSalary ? salaryHistory(actor, id) : Promise.resolve(null),
    canManage || actor.access.hr !== "none" ? offboardingView(actor, id) : Promise.resolve(null),
    canManage ? employeeOptions(actor) : Promise.resolve(null),
    canManage ? activeUserOptions(actor) : Promise.resolve([]),
  ]);
  const current = salary?.find((s) => s.status === "approved");
  const openTasks = tasks.filter((t) => t.status === "open" || t.status === "in_progress");

  return (
    <>
      <PageHeader
        eyebrow={`People · ${e.empNo}`}
        title={e.fullName}
        description={`${e.jobTitle} · ${e.department}${manager ? ` · reports to ${manager.fullName}` : ""}`}
        icon="users"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        {actor.access.hr !== "none" && (
          <Link href="/hr/employees" className="text-sm text-muted-foreground hover:text-foreground">
            ← Employees
          </Link>
        )}
        {e.status === "notice" && (
          <Callout tone="warning" title={`Leaving on ${e.exitDate ? formatDate(e.exitDate, "UTC") : "—"}`}>
            {e.exitReason}
          </Callout>
        )}
        {e.status === "exited" && (
          <Callout tone="neutral" title="Has left">
            {e.exitReason}
          </Callout>
        )}
        {linkedUser && !linkedUser.twoFactor?.confirmedAt && (
          <Callout tone="info">Their app account has no 2FA yet — it is forced at first sign-in (HR-S2).</Callout>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader title="Profile" />
            <dl className="flex flex-col gap-2 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Joined</dt>
                <dd>
                  {formatDate(e.joinDate, "UTC")} · {e.employmentType.replace("_", " ")}
                </dd>
              </div>
              {e.probationEndDate && (
                <div>
                  <dt className="text-xs text-muted-foreground">Probation ends</dt>
                  <dd>{formatDate(e.probationEndDate, "UTC")}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-muted-foreground">App account</dt>
                <dd>{linkedUser ? `${linkedUser.email} (${linkedUser.status})` : "Not linked"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Phone · emergency</dt>
                <dd>{[e.phone, e.emergencyContact].filter(Boolean).join(" · ") || "—"}</dd>
              </div>
            </dl>
            {canManage && (
              <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4 text-sm">
                <p className="text-xs text-muted-foreground">
                  Encrypted — reveal needs your authenticator and is audited (HR-S10)
                </p>
                {(["nic", "dob", "bank"] as const).map((f) => (
                  <div key={f} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {f === "nic" ? "NIC" : f === "dob" ? "Date of birth" : "Bank account"}:{" "}
                      {sensitive[f] ?? "not recorded"}
                    </span>
                    {sensitive[f] && (
                      <RevealButton id={e.id} field={f} label={f === "nic" ? "NIC" : f === "dob" ? "DOB" : "bank"} />
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Salary" description="Owner approval only; effective-dated; never automated (HR-08)" />
            {!canSeeSalary ? (
              <p className="text-sm text-muted-foreground">Salary is visible to HR, Finance and the Owner only.</p>
            ) : (
              <>
                {current ? (
                  <p className="text-sm">
                    In force from {formatDate(current.effectiveFrom, "UTC")}: basic{" "}
                    <span className="font-semibold tabular-nums">{formatMoney(current.basic)}</span> + allowances{" "}
                    {formatMoney(current.allowance)}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No approved salary yet — payroll leaves this person out until there is one.
                  </p>
                )}
                {salary && salary.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-1 text-xs text-muted-foreground">
                    {salary.map((s) => (
                      <li key={s.id}>
                        {formatDate(s.effectiveFrom, "UTC")}: {formatMoney(s.basic)} + {formatMoney(s.allowance)} —{" "}
                        {s.status.replace("_", " ")} · {s.reason}
                      </li>
                    ))}
                  </ul>
                )}
                {canManage && e.status !== "exited" && (
                  <Disclosure title="Propose a salary change" icon="chevron" className="mt-4">
                    <SalaryForm id={e.id} today={today} />
                  </Disclosure>
                )}
              </>
            )}
          </Card>
        </div>

        {openTasks.length > 0 && (
          <Card>
            <CardHeader title="Onboarding and HR tasks" />
            <ul className="flex flex-col gap-2 text-sm">
              {openTasks.map((t) => (
                <li key={t.id} className="flex justify-between gap-3">
                  <Link href={`/tasks?focus=${t.id}`} className="hover:underline">
                    {t.title}
                    <span className="block text-xs text-muted-foreground">
                      {t.owner?.name} · {t.notes}
                    </span>
                  </Link>
                  {t.dueAt && <StatusBadge tone={dueTone(t.dueAt)}>{formatDate(t.dueAt)}</StatusBadge>}
                </li>
              ))}
            </ul>
          </Card>
        )}

        {offboarding && (
          <Card>
            <CardHeader
              title="Offboarding"
              description="Exit completes only when every item is done and nothing is left owned (HR-10, HR-S7)"
            />
            {offboarding.blockerText.length > 0 && (
              <Callout tone="warning" title="Still owned">
                {offboarding.blockerText.join(" · ")}
              </Callout>
            )}
            <ul className="mt-3 flex flex-col gap-2 text-sm">
              {offboarding.items.map((i) => (
                <li key={i.field} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <StatusBadge tone={i.doneAt ? "success" : "neutral"}>{i.doneAt ? "Done" : "To do"}</StatusBadge>
                    {i.label}
                  </span>
                  {!i.doneAt && i.field !== "accessRevokedAt" && i.field !== "ownershipReassignedAt" && (
                    <EmployeeStep id={e.id} step="offboarding_item" label="Mark done" variant="ghost">
                      <input type="hidden" name="field" value={i.field} />
                    </EmployeeStep>
                  )}
                </li>
              ))}
            </ul>
            {canManage && offboarding.case.status !== "completed" && (
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                <ReassignForm id={e.id} users={users.filter((u) => u.id !== e.userId)} />
                <EmployeeStep id={e.id} step="complete_exit" label="Complete the exit" variant="primary" />
              </div>
            )}
          </Card>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Documents" description="03 HR / Employee files — restricted sharing" />
            {e.documents.length === 0 ? (
              <p className="text-sm text-muted-foreground">No documents filed.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {e.documents.map((d) => (
                  <li key={d.id}>
                    {d.fileId ? (
                      <a href={`/api/files/${d.fileId}`} className="underline">
                        {d.title}
                      </a>
                    ) : d.url ? (
                      <a href={d.url} className="underline" rel="noreferrer" target="_blank">
                        {d.title}
                      </a>
                    ) : (
                      d.title
                    )}{" "}
                    <span className="text-xs text-muted-foreground">{d.kind}</span>
                  </li>
                ))}
              </ul>
            )}
            {canManage && (
              <Disclosure title="File a document" icon="plus" className="mt-3">
                <DocumentForm id={e.id} />
              </Disclosure>
            )}
          </Card>
          <Card>
            <CardHeader title="Leave and equipment" />
            <ul className="flex flex-col gap-1 text-sm">
              {e.leaveBalances.map((b) => (
                <li key={b.id}>
                  {b.leaveType.name} {b.year}: {b.entitled.minus(b.taken).toString()} of {b.entitled.toString()} days
                  left
                </li>
              ))}
            </ul>
            <h3 className="mt-4 mb-2 text-sm font-semibold">Equipment</h3>
            {e.assignments.length === 0 ? (
              <p className="text-sm text-muted-foreground">None assigned.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {e.assignments.map((a) => (
                  <li key={a.id}>
                    <Link href={`/assets/${a.assetId}`} className="hover:underline">
                      {a.asset.tag} {a.asset.model}
                    </Link>{" "}
                    <span className="text-xs text-muted-foreground">
                      {a.returnedAt
                        ? `returned ${formatDate(a.returnedAt)} (${a.conditionIn})`
                        : `since ${formatDate(a.assignedAt)}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Performance reviews" />
            {e.reviews.length === 0 ? (
              <p className="text-sm text-muted-foreground">None yet.</p>
            ) : (
              <ul className="flex flex-col gap-2 text-sm">
                {e.reviews.map((r) => (
                  <li key={r.id} className="border-l-2 border-border pl-3">
                    {r.cycle}: {r.rating}/5
                    {r.goals && <span className="block text-xs text-muted-foreground">Goals: {r.goals}</span>}
                  </li>
                ))}
              </ul>
            )}
            {(canManage || manager) && (
              <Disclosure title="Add a review" icon="plus" className="mt-3">
                <ReviewForm id={e.id} />
              </Disclosure>
            )}
          </Card>
          <Card>
            <CardHeader title="Training" />
            {e.trainings.length === 0 ? (
              <p className="text-sm text-muted-foreground">None recorded.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm">
                {e.trainings.map((t) => (
                  <li key={t.id}>
                    {formatDate(t.date, "UTC")} · {t.course}
                    {t.provider ? ` (${t.provider})` : ""}
                    {t.cost ? ` · ${formatMoney(t.cost)}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {canManage && (
              <Disclosure title="Record training" icon="plus" className="mt-3">
                <TrainingForm id={e.id} today={today} />
              </Disclosure>
            )}
          </Card>
        </div>

        {canManage && options && e.status !== "exited" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Disclosure title="Edit details" icon="chevron">
              <EmployeeForm
                managers={options.employees}
                users={[
                  ...(linkedUser ? [{ id: linkedUser.id, name: `${linkedUser.name} — ${linkedUser.email}` }] : []),
                  ...options.users,
                ]}
                values={{
                  id: e.id,
                  version: e.version,
                  fullName: e.fullName,
                  jobTitle: e.jobTitle,
                  department: e.department,
                  managerId: e.managerId ?? "",
                  employmentType: e.employmentType,
                  probationEndDate: e.probationEndDate?.toISOString().slice(0, 10) ?? "",
                  phone: e.phone ?? "",
                  address: e.address ?? "",
                  emergencyContact: e.emergencyContact ?? "",
                  userId: e.userId ?? "",
                  status: e.status,
                }}
              />
            </Disclosure>
            {e.status !== "notice" && (
              <Disclosure title="Set an exit date" icon="chevron">
                <ExitForm id={e.id} version={e.version} />
              </Disclosure>
            )}
          </div>
        )}
      </div>
    </>
  );
}
