import { readSharedFile } from "@/server/services/files";
import { verifyShareToken } from "@/server/services/share-links";
import { logger } from "@/server/logger";

export const dynamic = "force-dynamic";

const gone = (text: string, status: number) =>
  new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });

/** E-93: a client opens the proposal or invoice we sent them, from a signed, expiring link — no sign-in. */
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const fileId = verifyShareToken(token);
  if (!fileId) return gone("This link has expired or is not valid. Please ask BIZmaster Solutions for a new one.", 404);
  try {
    const file = await readSharedFile(fileId);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": file.type,
        "Content-Disposition": `inline; filename="${encodeURIComponent(file.name)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch (e) {
    logger.warn({ err: e, fileId }, "shared link could not be opened");
    return gone("This link doesn't open a document. Please ask BIZmaster Solutions for a new one.", 404);
  }
}
