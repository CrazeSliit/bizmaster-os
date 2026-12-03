"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checked, int, opt, runAction, str } from "@/server/actions/run";
import { ValidationError } from "@/server/errors";
import { fileFromForm } from "@/server/services/files";
import {
  addEmployeeDocument,
  createEmployee,
  revealSensitive,
  setExitDate,
  updateEmployee,
} from "@/server/services/hr/employees";
import { proposeSalary } from "@/server/services/hr/compensation";
import { cancelLeave, decideLeave, requestLeave } from "@/server/services/hr/leave";
import { MAX_ATTENDANCE_BYTES, importAttendanceCsv, recordAttendance } from "@/server/services/hr/attendance";
import { exportPayroll, markPayrollPaid, markValidated, prepareRun, submitRun } from "@/server/services/hr/payroll";
import {
  completeItem,
  completeOffboarding,
  reassignOwnership,
  type OffboardingField,
} from "@/server/services/hr/offboarding";
import {
  addCandidate,
  addReview,
  addTraining,
  moveCandidate,
  openRole,
  setRoleStatus,
  type CandidateStage,
} from "@/server/services/hr/talent";
import type { ActionState } from "@/lib/action-state";

const EMPLOYEES = { routeKey: "hr.employees" };

function refresh(...paths: string[]) {
  for (const p of ["/hr", ...paths]) revalidatePath(p);
}

function employeeFields(fd: FormData) {
  return {
    fullName: str(fd, "fullName"),
    jobTitle: str(fd, "jobTitle"),
    department: str(fd, "department"),
    managerId: opt(fd, "managerId"),
    employmentType: (opt(fd, "employmentType") ?? "permanent") as "permanent",
    joinDate: str(fd, "joinDate"),
    probationEndDate: opt(fd, "probationEndDate") ?? "",
    userId: opt(fd, "userId"),
    phone: opt(fd, "phone"),
    address: opt(fd, "address"),
    emergencyContact: opt(fd, "emergencyContact"),
    nic: opt(fd, "nic") ?? "",
    dob: opt(fd, "dob") ?? "",
    bank: opt(fd, "bank"),
  };
}

export async function createEmployeeAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  let target = "";
  const res = await runAction(
    fd,
    async (actor) => {
      target = `/hr/employees/${(await createEmployee(actor, employeeFields(fd))).id}`;
    },
    EMPLOYEES,
  );
  if (!res.ok) return res;
  refresh("/hr/employees");
  redirect(target);
}

export async function employeeAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const id = str(fd, "id");
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "update": {
          const f = employeeFields(fd);
          await updateEmployee(actor, id, {
            ...f,
            joinDate: undefined,
            version: int(fd, "version"),
            status: (opt(fd, "status") as "active") ?? undefined,
          });
          return "Saved.";
        }
        case "reveal": {
          const field = str(fd, "field") as "nic" | "dob" | "bank";
          const value = await revealSensitive(actor, id, field);
          return {
            message: value ? `${field.toUpperCase()}: ${value} (this view is in the audit log)` : "Not recorded.",
          };
        }
        case "document": {
          await addEmployeeDocument(actor, id, {
            title: str(fd, "title"),
            kind: str(fd, "kind"),
            url: opt(fd, "url"),
            file: await fileFromForm(fd.get("file")),
          });
          return "Document filed.";
        }
        case "salary":
          await proposeSalary(actor, id, {
            basic: str(fd, "basic").replace(/,/g, ""),
            allowance: (opt(fd, "allowance") ?? "0").replace(/,/g, ""),
            effectiveFrom: str(fd, "effectiveFrom"),
            reason: str(fd, "reason"),
          });
          return "Sent to the Owner — the new salary applies only once approved (HR-08).";
        case "exit":
          await setExitDate(actor, id, {
            exitDate: str(fd, "exitDate"),
            reason: str(fd, "reason"),
            version: int(fd, "version"),
          });
          return "Exit date set — the offboarding checklist has started.";
        case "review": {
          await addReview(actor, id, {
            cycle: str(fd, "cycle"),
            rating: Number(str(fd, "rating")),
            goals: opt(fd, "goals"),
            notes: opt(fd, "notes"),
          });
          return "Review saved.";
        }
        case "training":
          await addTraining(actor, id, {
            course: str(fd, "course"),
            provider: opt(fd, "provider"),
            date: str(fd, "date"),
            cost: opt(fd, "cost"),
            certificateUrl: opt(fd, "certificateUrl"),
          });
          return "Training recorded.";
        case "offboarding_item":
          await completeItem(actor, id, str(fd, "field") as OffboardingField);
          return "Done.";
        case "reassign": {
          const moved = await reassignOwnership(actor, id, str(fd, "toUserId"));
          return `Reassigned: ${
            Object.entries(moved)
              .filter(([, n]) => n)
              .map(([k, n]) => `${n} ${k}`)
              .join(", ") || "nothing was open"
          }.`;
        }
        case "complete_exit":
          await completeOffboarding(actor, id);
          return "Exit completed.";
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "hr.employee" },
  );
  if (res.ok && step !== "reveal") refresh("/hr/employees", `/hr/employees/${id}`);
  return res;
}

export async function leaveAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      if (step === "request") {
        const r = await requestLeave(actor, {
          employeeId: opt(fd, "employeeId"),
          leaveTypeId: str(fd, "leaveTypeId"),
          startDate: str(fd, "startDate"),
          endDate: opt(fd, "endDate") ?? str(fd, "startDate"),
          halfDay: (opt(fd, "halfDay") ?? "none") as "none",
          reason: opt(fd, "reason"),
          acceptNoPay: checked(fd, "acceptNoPay"),
        });
        return r.warning ?? `Requested ${r.request.days.toString()} day(s) — your approver has a task.`;
      }
      if (step === "decide") {
        await decideLeave(actor, str(fd, "id"), {
          decision: str(fd, "decision") as "approve",
          note: opt(fd, "note"),
          version: int(fd, "version"),
        });
        return "Decision saved.";
      }
      if (step === "cancel") {
        await cancelLeave(actor, str(fd, "id"));
        return "Leave cancelled.";
      }
      throw new ValidationError("Unknown step.");
    },
    { routeKey: "hr.leave" },
  );
  if (res.ok) refresh("/hr/leave");
  return res;
}

export async function attendanceAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const res = await runAction(
    fd,
    async (actor) => {
      if (str(fd, "step") === "import") {
        const f = fd.get("file");
        if (!(f instanceof File) || f.size === 0)
          throw new ValidationError("Choose the CSV from the attendance device.", { file: "Required" });
        if (f.size > MAX_ATTENDANCE_BYTES) throw new ValidationError("The file is larger than 1 MB.");
        const r = await importAttendanceCsv(actor, await f.text());
        if (r.errors.length)
          throw new ValidationError(
            `Nothing imported: ${r.errors
              .slice(0, 5)
              .map((e) => `line ${e.line}: ${e.message}`)
              .join("; ")}`,
          );
        return `Imported ${r.imported} record(s).`;
      }
      const a = await recordAttendance(actor, {
        employeeId: str(fd, "employeeId"),
        date: str(fd, "date"),
        checkIn: opt(fd, "checkIn"),
        checkOut: opt(fd, "checkOut"),
      });
      return `Saved — ${a.status}.`;
    },
    { routeKey: "hr.attendance" },
  );
  if (res.ok) refresh("/hr/attendance");
  return res;
}

export async function payrollAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "prepare": {
          const r = await prepareRun(actor, str(fd, "period"));
          return `Calculated for ${r.totals.employees} employee(s).${r.warnings.length ? ` ${r.warnings.length} warning(s) to review.` : ""}`;
        }
        case "validate":
          await markValidated(actor, str(fd, "id"), str(fd, "validated") === "true");
          return "Saved.";
        case "submit":
          await submitRun(actor, str(fd, "id"), int(fd, "version"));
          return "Sent to the Owner for approval.";
        case "paid":
          await markPayrollPaid(actor, str(fd, "id"), str(fd, "paidOn"));
          return "Payroll recorded as paid — payslips are released and the period is locked.";
        case "export": {
          const r = await exportPayroll(actor, str(fd, "id"), str(fd, "kind") as "bank");
          return {
            message: "File ready — this export is in the audit log.",
            data: { fileName: r.fileName, csv: r.csv },
          };
        }
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "hr.payroll" },
  );
  if (res.ok && step !== "export") refresh("/hr/payroll");
  return res;
}

export async function recruitmentAction(_: ActionState | null, fd: FormData): Promise<ActionState> {
  const step = str(fd, "step");
  const res = await runAction(
    fd,
    async (actor) => {
      switch (step) {
        case "open":
          await openRole(actor, {
            title: str(fd, "title"),
            department: str(fd, "department"),
            ownerId: opt(fd, "ownerId"),
          });
          return "Role opened.";
        case "status":
          await setRoleStatus(actor, str(fd, "id"), str(fd, "status") as "open");
          return "Saved.";
        case "candidate":
          await addCandidate(actor, str(fd, "id"), {
            name: str(fd, "name"),
            email: opt(fd, "email"),
            phone: opt(fd, "phone"),
            notes: opt(fd, "notes"),
          });
          return "Candidate added.";
        case "move": {
          const stage = str(fd, "stage") as CandidateStage;
          await moveCandidate(actor, str(fd, "id"), stage, {
            offerSummary: opt(fd, "offerSummary"),
            monthlyOffer: opt(fd, "monthlyOffer"),
          });
          return stage === "offer" ? "Offer sent to the Owner for approval." : "Moved.";
        }
        default:
          throw new ValidationError("Unknown step.");
      }
    },
    { routeKey: "hr.recruitment" },
  );
  if (res.ok) refresh("/hr/recruitment");
  return res;
}
