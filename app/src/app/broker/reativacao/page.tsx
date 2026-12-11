import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { ReactivationView } from "@/components/reactivation/reactivation-view";

export default async function BrokerReactivationPage({ searchParams }: { searchParams: Promise<{ lead?: string }> }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const { lead } = await searchParams;
  return <ReactivationView highlightId={lead} />;
}
