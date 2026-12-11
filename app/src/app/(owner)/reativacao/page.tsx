import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { ReactivationAdmin } from "@/components/reactivation/reactivation-admin";

export default async function ReactivationAdminPage() {
  const session = await auth();
  if (!session?.user) redirect("/login");
  if (session.user.role !== "OWNER" && session.user.role !== "ADMIN") redirect("/broker/dashboard");
  return <ReactivationAdmin />;
}
