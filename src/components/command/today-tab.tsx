import { ExportButtons } from "@/components/command/export-buttons";
import type { CommandParams } from "@/components/command/filter-bar";
import { AttentionList } from "@/components/shared/attention-list";
import { KpiTile } from "@/components/shared/kpi-tile";
import { Card, CardHeader } from "@/components/ui/card";
import type { UserActor } from "@/server/policies/actor";
import { today } from "@/server/services/command-centre/today";
import { formatMoneyCompact } from "@/lib/money";

export async function TodayTab({ actor, params, now }: { actor: UserActor; params: CommandParams; now: Date }) {
  const t = await today(actor, now);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <KpiTile
          label="Overdue tasks"
          value={t.overdueTasks}
          hint="Whole team"
          href="/tasks?view=team"
          accent="management"
          alert={t.overdueTasks > 0}
        />
        <KpiTile label="Meetings today" value={t.meetings} accent="crm" />
        <KpiTile
          label="Approvals for me"
          value={t.approvals}
          href="/approvals"
          accent="management"
          alert={t.approvals > 0}
        />
        {t.renewals30 !== null && (
          <KpiTile label="Renewals ≤ 30 days" value={t.renewals30} href="/command?tab=renewals" accent="renewals" />
        )}
        <KpiTile
          label="Open pipeline"
          value={formatMoneyCompact(t.pipeline)}
          href="/command?tab=pipeline"
          accent="crm"
        />
        {t.partnerPayable !== null && (
          <KpiTile
            label="Partner payable"
            value={formatMoneyCompact(t.partnerPayable)}
            href="/command?tab=partners"
            accent="finance"
          />
        )}
      </div>
      <Card>
        <CardHeader
          title="Needs your attention"
          description="Overdue first, then by due date"
          action={<ExportButtons params={{ tab: params.tab }} />}
        />
        <AttentionList
          items={t.attention}
          now={now}
          empty="Nothing needs your attention. Open the pipeline or the projects to plan ahead."
        />
      </Card>
    </>
  );
}
