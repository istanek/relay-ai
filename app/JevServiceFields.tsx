"use client";
import type { ReactNode } from "react";
import type { HarnessSettings } from "@/lib/types";

/**
 * The fields of the service that answers Jev: TypeSafe's key and model version, given as `typeSafe`. The settings are
 * passed in for the choice of service that comes next.
 */
export default function JevServiceFields({ typeSafe }: {
  settings: HarnessSettings; onChange: (settings: HarnessSettings) => void; typeSafe: ReactNode;
}) {
  return <>{typeSafe}</>;
}
