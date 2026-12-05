import type { Route } from "next";
import { redirect } from "next/navigation";

import { accountPath } from "@/lib/modules/account";

/** The sidebar's name and the phone's "My profile" point at /account itself; My account opens on its first tab. */
export default function AccountPage() {
  redirect(accountPath as Route);
}
