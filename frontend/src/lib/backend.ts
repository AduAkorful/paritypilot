import { backendOrigin } from "@/backend-origin";

export type BackendConfig = { ok: true; origin: string } | { ok: false; reason: string };

export function backendUrl(): BackendConfig {
  const configured = process.env.NEXT_PUBLIC_BACKEND_URL;
  if (!configured) return { ok: false, reason: "The backend origin is not configured." };
  try {
    return { ok: true, origin: backendOrigin(configured) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "The backend origin is not usable." };
  }
}
