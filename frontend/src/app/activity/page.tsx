import { redirect } from "next/navigation";

// Activity is a section of Portfolio now; old links land on it.
export default function ActivityPage() {
  redirect("/positions#activity");
}
