import { requireActor } from "@/server/auth/next";
import { downloadError } from "@/server/download-error";
import { readStoredFile } from "@/server/services/files";

export const dynamic = "force-dynamic";

/** Download a stored file (receipts …) after a record-access check. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await requireActor();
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
    return downloadError(e, "file download", { fileId: id });
  }
}
