import type { Metadata } from "next";
import { getRoute } from "@/config/modules";
import { ModuleShellPage } from "@/components/shared/module-shell-page";

export const metadata: Metadata = { title: getRoute("crm.proposals").route.label };

export default function Page() {
  return <ModuleShellPage routeKey="crm.proposals" />;
}
