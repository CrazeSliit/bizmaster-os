import { requireActor } from "@/server/auth/next";
import { DomainError } from "@/server/errors";
import { readStoredFile } from "@/server/services/files";

export const dynamic = "force-dynamic";

/** Download a stored file (receipts …) after a record-access check. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireActor();
    const { id } = await params;
    const file = await readStoredFile(actor, id);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.type,
        "Content-Disposition": `inline; filename="${encodeURIComponent(file.name)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    const status = e instanceof DomainError ? e.status : 500;
    return new Response(null, { status });
  }
}
