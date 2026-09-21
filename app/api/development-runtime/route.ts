import { developmentStatus } from "@/lib/developmentRuntime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() { return Response.json(developmentStatus(), { headers: { "cache-control": "no-store" } }); }
