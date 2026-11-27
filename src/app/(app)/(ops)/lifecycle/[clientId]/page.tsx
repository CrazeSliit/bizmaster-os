import type { Metadata } from "next";
import { ModuleShellPage } from "@/components/shared/module-shell-page";

export const metadata: Metadata = { title: "Client lifecycle" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  // The clientId is resolved against the Client record in M5 (OPS-11).
  await params;
  return <ModuleShellPage routeKey="lifecycle.client" />;
}
