import { screenRequest } from "@/lib/integrations/screenRoute";
import { isPortableFixer } from "@/lib/integrations/portableFixer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!isPortableFixer()) return Response.json({ error: "Fixer is not active." }, { status: 404 });
  return screenRequest(request);
}
