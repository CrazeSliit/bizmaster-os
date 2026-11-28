"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { Priority, ProjectStage } from "@prisma/client";
import { checked, int, localDateTime, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { fileFromForm } from "@/server/services/files";
import {
  addLesson,
  addMember,
  addMilestone,
  completeMilestone,
  confirmIssuesResolved,
  createProject,
  moveProjectStage,
  recordClientAcceptance,
  recordExecutionChecks,
  recordRenewalDecision,
  rescheduleMilestone,
  saveHandover,
  signOffScope,
} from "@/server/services/ops/projects";
import {
  closeEmailDraft,
  completeHealthCheck,
  createUpsellFromHealthCheck,
  sendEmailDraft,
  toggleOnboardingItem,
  updateEmailDraft,
} from "@/server/services/ops/clients";
import { createTicket, updateTicket, TICKET_STATUSES } from "@/server/services/ops/support";
import { cancelDeal } from "@/server/services/ops/onboarding";
import type { ActionState } from "@/lib/action-state";

const PROJECTS = { routeKey: "ops.projects" };
const CLIENTS = { routeKey: "ops.clients" };

function refresh(...paths: string[]) {
  for (const p of ["/ops", "/command", ...paths]) revalidatePath(p);
}

export async function createProjectAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      const p = await createProject(actor, {
        clientId: str(fd, "clientId"),
        name: str(fd, "name"),
        pmId: str(fd, "pmId"),
        templateId: str(fd, "templateId"),
        startDate: str(fd, "startDate"),
      });
      target = `/ops/projects/${p.id}`;
    },
    PROJECTS,
  );
  if (!res.ok) return res;
  refresh("/ops/projects");
  redirect(target);
}

export async function projectStepAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  // A missing definition of done comes back as a validation error listing what is missing (OPS-S3/S4).
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "move": {
          const p = await moveProjectStage(
            actor,
            id,
            str(fd, "to") as ProjectStage,
            int(fd, "version"),
            opt(fd, "note"),
          );
          return `Moved to ${p.stage.replace("_", "-")}.`;
        }
        case "scope": {
          const file = await fileFromForm(fd.get("file"));
          await signOffScope(actor, id, { signedOn: str(fd, "signedOn"), signer: str(fd, "signer"), file });
          return "Scope sign-off recorded.";
        }
        case "execution":
          await recordExecutionChecks(actor, id, {
            qaPassed: checked(fd, "qaPassed"),
            feedbackLogged: checked(fd, "feedbackLogged"),
          });
          return "Saved.";
        case "acceptance":
          await recordClientAcceptance(actor, id, {
            acceptedOn: str(fd, "acceptedOn"),
            acceptedBy: str(fd, "acceptedBy"),
          });
          return "Client acceptance recorded — the go-live invoice is ready for Finance and a health check is booked in 30 days.";
        case "issues":
          await confirmIssuesResolved(actor, id);
          return "Confirmed.";
        case "renewal":
          await recordRenewalDecision(actor, id, str(fd, "decision") as "renew", str(fd, "note"));
          return "Renewal decision recorded.";
        case "lesson":
          await addLesson(actor, id, str(fd, "text"), opt(fd, "sopId"));
          return "Lesson added.";
        case "member":
          await addMember(actor, id, str(fd, "userId"), opt(fd, "role") ?? "member");
          return "Added to the team.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    PROJECTS,
  );
  if (res.ok) refresh("/ops/projects", `/ops/projects/${id}`);
  return res;
}

export async function handoverAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      const systems = fd.getAll("credSystem").map(String);
      const refs = fd.getAll("credReference").map(String);
      const r = await saveHandover(actor, id, {
        documentationUrl: opt(fd, "documentationUrl") ?? "",
        trainingNotesUrl: opt(fd, "trainingNotesUrl") ?? "",
        supportContacts: opt(fd, "supportContacts"),
        renewalDate: opt(fd, "renewalDate") ?? "",
        credentialReferences: systems
          .map((system, i) => ({ system: system.trim(), vaultReference: (refs[i] ?? "").trim() }))
          .filter((c) => c.system && c.vaultReference),
      });
      return r.missing.length ? `Saved. Still missing: ${r.missing.join(", ")}.` : "Handover pack complete.";
    },
    PROJECTS,
  );
  if (res.ok) refresh(`/ops/projects/${id}`);
  return res;
}

export async function milestoneAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const projectId = str(fd, "projectId");
  const res = await runAction(
    fd,
    async (actor) => {
      if (step === "add") {
        await addMilestone(actor, projectId, {
          name: str(fd, "name"),
          stage: str(fd, "stage") as "planning",
          dueDate: str(fd, "dueDate"),
          billable: checked(fd, "billable"),
          amount: opt(fd, "amount") ?? "",
          ownerId: str(fd, "ownerId"),
        });
        return "Milestone added.";
      }
      if (step === "complete") {
        await completeMilestone(actor, str(fd, "id"));
        return "Milestone done.";
      }
      if (step === "reschedule") {
        await rescheduleMilestone(actor, str(fd, "id"), str(fd, "dueDate"), str(fd, "reason"));
        return "Rescheduled.";
      }
      throw new ValidationError("Unknown step.");
    },
    PROJECTS,
  );
  if (res.ok) refresh(`/ops/projects/${projectId}`, "/ops/projects");
  return res;
}

export async function onboardingAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const clientId = str(fd, "clientId");
  const res = await runAction(
    fd,
    async (actor) => {
      await toggleOnboardingItem(actor, str(fd, "id"), str(fd, "done") === "true", opt(fd, "notes"));
    },
    CLIENTS,
  );
  if (res.ok) refresh(`/ops/clients/${clientId}`);
  return res;
}

export async function healthCheckAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      if (str(fd, "step") === "upsell") {
        target = `/crm/opportunities/${(await createUpsellFromHealthCheck(actor, id)).id}`;
        return;
      }
      const score = (k: string) => Number(str(fd, k));
      const h = await completeHealthCheck(actor, id, {
        valueScore: score("valueScore"),
        satisfactionScore: score("satisfactionScore"),
        usageScore: score("usageScore"),
        paymentScore: score("paymentScore"),
        notes: opt(fd, "notes"),
        upsellNotes: opt(fd, "upsellNotes"),
      });
      return h.churnRisk
        ? `Scored ${h.score?.toString()}/5 — the client is flagged at risk and the Owner was told.`
        : `Scored ${h.score?.toString()}/5. The next check is in a quarter.`;
    },
    { routeKey: "ops.health" },
  );
  if (!res.ok) return res;
  refresh("/ops/health-checks", "/ops/clients");
  if (target) redirect(target);
  return res;
}

export async function emailDraftAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const res = await runAction(
    fd,
    async (actor) => {
      const step = str(fd, "step");
      if (step === "save" || step === "send") {
        await updateEmailDraft(actor, id, {
          subject: str(fd, "subject"),
          body: str(fd, "body"),
          toEmail: str(fd, "toEmail"),
        });
        if (step === "send") {
          await sendEmailDraft(actor, id);
          return "Sent.";
        }
        return "Draft saved.";
      }
      await closeEmailDraft(actor, id, step === "discard" ? "discarded" : "sent_manually");
      return step === "discard" ? "Discarded." : "Marked as sent.";
    },
    CLIENTS,
  );
  if (res.ok) refresh("/ops/clients");
  return res;
}

export async function ticketAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      if (str(fd, "step") === "create") {
        const t = await createTicket(actor, {
          clientId: str(fd, "clientId"),
          projectId: opt(fd, "projectId"),
          title: str(fd, "title"),
          description: str(fd, "description"),
          priority: (opt(fd, "priority") ?? "normal") as Priority,
          assigneeId: opt(fd, "assigneeId"),
        });
        return `Ticket ${t.number} logged — give the client this reference.`;
      }
      const status = str(fd, "status");
      if (!(TICKET_STATUSES as readonly string[]).includes(status)) throw new ValidationError("Choose a status.");
      await updateTicket(actor, str(fd, "id"), {
        status: status as "open",
        assigneeId: opt(fd, "assigneeId"),
        nextAction: opt(fd, "nextAction"),
        nextActionDueAt: localDateTime(fd, "nextActionDueAt"),
        note: opt(fd, "note"),
        version: int(fd, "version"),
      });
      return "Ticket updated.";
    },
    { routeKey: "ops.support" },
  );
  if (res.ok) refresh("/ops/support");
  return res;
}

export async function cancelDealAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      const r = await cancelDeal(actor, str(fd, "dealId"), str(fd, "reason"));
      return `Deal cancelled.${r.voidRequests ? ` ${r.voidRequests} issued invoice${r.voidRequests === 1 ? "" : "s"} sent to the Owner to void.` : ""}`;
    },
    PROJECTS,
  );
  if (res.ok) refresh("/ops/projects", "/crm");
  return res;
}
