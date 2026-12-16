import { redirect } from "next/navigation";

/** My week is part of Today now; older links and emails still come here. */
export default function MyWeekPage() {
  redirect("/dashboard");
}
