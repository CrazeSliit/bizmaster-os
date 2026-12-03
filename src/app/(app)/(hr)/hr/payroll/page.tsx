import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { requirePage } from "@/server/auth/next";
import { canSeeSalary } from "@/server/services/hr/employees";
import { getRun, myPayslips } from "@/server/services/hr/payroll";
import { PageHeader } from "@/components/shared/page-header";
import { LinkTabs } from "@/components/shared/link-tabs";
import { Disclosure } from "@/components/shared/disclosure";
import { PrintPdfLink } from "@/components/shared/pdf-button";
import { Card, CardHeader, TableWrap, td, th } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Callout, StatusBadge, type Tone } from "@/components/ui/status";
import { TIME_ZONE } from "@/config/brand";
import { formatMoney } from "@/lib/money";
import { periodContaining, shiftPeriod } from "@/lib/periods";
import { toDateKey } from "@/lib/workdays";
import { PayrollStep } from "../forms";

export const metadata: Metadata = { title: getRoute("hr.payroll").route.label };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft — HR review", tone: "neutral" },
  review: { label: "Waiting for the Owner", tone: "info" },
  approved: { label: "Approved — Finance to pay", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  locked: { label: "Paid and locked", tone: "success" },
};

export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const actor = await requirePage("app", "hr.payroll");
  const sp = await searchParams;
  const now = new Date();
  const today = toDateKey(now, TIME_ZONE);
  const mine = await myPayslips(actor);
  const reader = canSeeSalary(actor);
  const { route } = getRoute("hr.payroll");
  const current = periodContaining("month", now);
  const months = [current, shiftPeriod(current, -1), shiftPeriod(current, -2), shiftPeriod(current, 1)];
  const period = sp.period && /^\d{4}-\d{2}$/.test(sp.period) ? sp.period : current.key;
  const data = reader ? await getRun(actor, period) : null;
  const hr = actor.access.hr === "full";
  const finance = actor.isOwner || actor.roleKeys.includes("finance");

  return (
    <>
      <PageHeader
        eyebrow="People · Ch.07"
        title={route.label}
        description={route.purpose}
        icon="banknote"
        accent="hr"
      />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-10">
        <Card>
          <CardHeader title="My payslips" description="Released once salaries are paid; viewing is logged (HR-07)" />
          {mine.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payslips yet.</p>
          ) : (
            <TableWrap label="My payslips">
              <thead>
                <tr>
                  <th className={th}>Month</th>
                  <th className={th}>Gross</th>
                  <th className={th}>EPF (8%)</th>
                  <th className={th}>APIT</th>
                  <th className={th}>Net</th>
                  <th className={th} />
                </tr>
              </thead>
              <tbody>
                {mine.map((p) => (
                  <tr key={p.id}>
                    <td className={td}>{p.period}</td>
                    <td className={`${td} tabular-nums`}>{formatMoney(p.gross)}</td>
                    <td className={`${td} tabular-nums`}>{formatMoney(p.epfEmployee)}</td>
                    <td className={`${td} tabular-nums`}>{formatMoney(p.apit)}</td>
                    <td className={`${td} font-medium tabular-nums`}>{formatMoney(p.net)}</td>
                    <td className={td}>
                      <PrintPdfLink href={`/api/payslips/${p.id}`} className="underline underline-offset-4">
                        PDF
                      </PrintPdfLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Card>

        {reader && data && (
          <>
            <LinkTabs
              label="Payroll month"
              current={period}
              items={months.map((m) => ({ key: m.key, label: m.label, href: `/hr/payroll?period=${m.key}` }))}
            />
            {!data.run ? (
              <Card>
                <CardHeader
                  title={`No payroll for ${period} yet`}
                  description="The draft uses each person's approved salary and allowances, deducts no-pay leave and applies the statutory tables"
                />
                {hr && <PayrollStep step="prepare" label={`Calculate ${period}`} period={period} variant="primary" />}
              </Card>
            ) : (
              <>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <CardHeader
                      title={`Payroll ${data.run.period}`}
                      description={`${data.totals?.employees ?? 0} employee(s)`}
                    />
                    <StatusBadge tone={STATUS[data.run.status]?.tone ?? "neutral"}>
                      {STATUS[data.run.status]?.label ?? data.run.status}
                    </StatusBadge>
                  </div>
                  {data.totals && (
                    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                      {(
                        [
                          ["Gross", data.totals.gross],
                          ["Net to employees", data.totals.net],
                          [
                            "EPF employee + employer",
                            (Number(data.totals.epfEmployee) + Number(data.totals.epfEmployer)).toFixed(2),
                          ],
                          ["ETF", data.totals.etf],
                          ["APIT withheld", data.totals.apit],
                          ["Employer cost", data.totals.employerCost],
                        ] as const
                      ).map(([l, v]) => (
                        <div key={l}>
                          <dt className="text-xs text-muted-foreground">{l}</dt>
                          <dd className="font-medium tabular-nums">{formatMoney(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {(data.run.warnings as string[]).length > 0 && (
                    <Callout tone="warning" title="Review before approval" className="mt-4">
                      <ul className="list-disc pl-5">
                        {(data.run.warnings as string[]).map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                    </Callout>
                  )}
                  <div className="mt-4 flex flex-wrap gap-3">
                    {hr && data.run.status === "draft" && (
                      <>
                        <PayrollStep step="prepare" label="Recalculate" period={period} />
                        <PayrollStep
                          step="submit"
                          label="Send to the Owner for approval"
                          id={data.run.id}
                          version={data.run.version}
                          variant="primary"
                        />
                      </>
                    )}
                    {(hr || finance) &&
                      !data.run.validatedWithAccountant &&
                      ["draft", "review", "approved"].includes(data.run.status) && (
                        <PayrollStep step="validate" label="Mark validated with the accountant" id={data.run.id}>
                          <input type="hidden" name="validated" value="true" />
                        </PayrollStep>
                      )}
                    {finance && data.run.status === "approved" && (
                      <PayrollStep step="paid" label="Record the salary payment" id={data.run.id} variant="primary">
                        <Field label="Paid on" htmlFor="pr-paid">
                          <Input id="pr-paid" name="paidOn" type="date" defaultValue={today} max={today} required />
                        </Field>
                      </PayrollStep>
                    )}
                    {["approved", "paid", "locked"].includes(data.run.status) && (
                      <>
                        <PayrollStep step="export" label="Bank transfer file" id={data.run.id}>
                          <input type="hidden" name="kind" value="bank" />
                        </PayrollStep>
                        <PayrollStep step="export" label="EPF / ETF schedule" id={data.run.id}>
                          <input type="hidden" name="kind" value="epf" />
                        </PayrollStep>
                      </>
                    )}
                  </div>
                  {data.run.validatedWithAccountant && (
                    <p className="mt-3 text-xs text-muted-foreground">Validated with the accountant.</p>
                  )}
                </Card>
                <Disclosure
                  title={`Payslips (${data.slips.length})`}
                  icon="chevron"
                  defaultOpen={data.run.status === "draft"}
                >
                  <TableWrap label="Payslips">
                    <thead>
                      <tr>
                        <th className={th}>Employee</th>
                        <th className={th}>Basic + allowance</th>
                        <th className={th}>No-pay</th>
                        <th className={th}>Gross</th>
                        <th className={th}>EPF 8%</th>
                        <th className={th}>APIT</th>
                        <th className={th}>Net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.slips.map((s) => (
                        <tr key={s.id}>
                          <td className={td}>
                            {s.name}
                            <span className="block text-xs text-muted-foreground">{s.empNo}</span>
                          </td>
                          <td className={`${td} tabular-nums`}>
                            {formatMoney(s.basic)}
                            <span className="block text-xs text-muted-foreground">+ {formatMoney(s.allowance)}</span>
                          </td>
                          <td className={`${td} tabular-nums`}>
                            {Number(s.noPayDays) > 0 ? `${s.noPayDays} d · −${formatMoney(s.noPayDeduction)}` : "—"}
                          </td>
                          <td className={`${td} tabular-nums`}>{formatMoney(s.gross)}</td>
                          <td className={`${td} tabular-nums`}>{formatMoney(s.epfEmployee)}</td>
                          <td className={`${td} tabular-nums`}>{formatMoney(s.apit)}</td>
                          <td className={`${td} font-medium tabular-nums`}>{formatMoney(s.net)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </TableWrap>
                </Disclosure>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
