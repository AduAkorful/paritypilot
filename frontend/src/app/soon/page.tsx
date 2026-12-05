import { redirect } from "next/navigation";

// The guide now lives on Home as "How it works" and "Common questions"; old links land there.
export default function HelpPage() {
  redirect("/#how-it-works");
}
