import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db";
import { systemActor } from "@/server/policies/actor";
import { createLead } from "@/server/services/crm/pipeline";
import { ValidationError } from "@/server/errors";
import {
  DELIVERY_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  verifySignature,
} from "@/server/integrations/webhooks/hmac";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;

/** Website contact form / WhatsApp bot payload (CRM-10). */
const payload = z.object({
  companyName: z.string().trim().min(2).max(200),
  contactName: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(200).optional(),
  position: z.string().trim().max(120).optional(),
  industry: z.string().trim().max(120).optional(),
  message: z.string().trim().max(5000).optional(),
  source: z.enum(["website", "whatsapp"]).default("website"),
});

/**
 * POST /api/webhooks/leads — creates a lead from a signed request. The lead is
 * assigned an owner and its 1-working-day first-contact clock starts. An existing
 * contact (same email or phone) is linked automatically (CRM-11).
 */
export async function POST(req: Request) {
  const secret = process.env.LEAD_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "not_configured" }, { status: 503 });
  const length = Number(req.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
  const body = await req.text();
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });

  const check = verifySignature({
    secret,
    timestamp: req.headers.get(TIMESTAMP_HEADER),
    signature: req.headers.get(SIGNATURE_HEADER),
    body,
  });
  if (check !== "ok") return NextResponse.json({ error: `signature_${check}` }, { status: 401 });

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = payload.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_payload",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      { status: 422 },
    );
  }

  // A retried delivery creates nothing new.
  const deliveryId = req.headers.get(DELIVERY_HEADER)?.trim().slice(0, 120) || null;
  if (deliveryId) {
    const seen = await prisma.lead.findFirst({
      where: { rawPayload: { path: ["deliveryId"], equals: deliveryId } },
      select: { number: true },
    });
    if (seen) return NextResponse.json({ status: "duplicate_delivery", lead: seen.number }, { status: 200 });
  }

  const p = parsed.data;
  try {
    const res = await createLead(
      systemActor(`webhook:leads:${p.source}`),
      {
        companyName: p.companyName,
        contactName: p.contactName,
        phone: p.phone,
        email: p.email,
        position: p.position,
        industry: p.industry,
        requirement: p.message,
        sourceKey: p.source,
      },
      { channel: p.source === "whatsapp" ? "whatsapp" : "webhook", rawPayload: { deliveryId, body: p } },
    );
    if (res.status !== "created") return NextResponse.json({ error: "not_created" }, { status: 409 });
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.leadId }, select: { number: true } });
    return NextResponse.json({ status: "created", lead: lead.number, linkedToExisting: res.linked }, { status: 201 });
  } catch (e) {
    if (e instanceof ValidationError)
      return NextResponse.json({ error: "invalid_payload", message: e.message }, { status: 422 });
    throw e;
  }
}
