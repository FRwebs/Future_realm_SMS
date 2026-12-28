import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/auth/session";
import { getDefaultPathForRole } from "@/lib/auth/roles";

export const metadata: Metadata = { title: "FutureRealm SMS" };
export const dynamic = "force-dynamic";

/**
 * Where the app saved to a phone opens.
 *
 * It used to open at "/", which is the public marketing page — so a teacher who had added the app to their
 * home screen, and was signed in, was met by a sales page whose top bar offered only "Sign up" (MO-007). This
 * sends them to their own workspace instead, and anybody not signed in to the sign-in page.
 *
 * It is a route rather than a fixed `start_url` because which workspace a person belongs in depends on their
 * role, and a manifest cannot ask.
 */
export default async function StartPage() {
  const session = await getServerSession();
  redirect(session ? getDefaultPathForRole(session.role) : "/login");
}
