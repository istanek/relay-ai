import { NextResponse, type NextRequest } from "next/server";
import { checkHttpRequest, responseSecurityHeaders } from "./lib/security/httpPerimeter";

/** Intentionally covers pages, static resources and every API, not selected routes. */
export function proxy(request: NextRequest) {
  const response = checkHttpRequest(request) ?? NextResponse.next();
  for (const [name, value] of Object.entries(responseSecurityHeaders())) response.headers.set(name, value);
  return response;
}
export const config = { matcher: "/:path*" };
