import { sameOriginJson } from '@/lib/security/http';
type WindowState = { available: boolean; name: string; maximized: boolean; minimizeHides: boolean };
const bridge = () => (globalThis as typeof globalThis & { __relayWindowControls?: {
  state: () => WindowState; action: (action: string) => WindowState;
} }).__relayWindowControls;
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET() {
  return Response.json(bridge()?.state() ?? { available: false }, { headers: { 'cache-control': 'no-store' } });
}
export async function POST(request: Request) {
  if (!sameOriginJson(request)) return Response.json({ error: 'Expected same-origin JSON.' }, { status: 403 });
  const controls = bridge();
  if (!controls) return Response.json({ error: 'No desktop window controls.' }, { status: 404 });
  try {
    const body = await request.json();
    if (!['minimize', 'maximize', 'close'].includes(body?.action) || Object.keys(body).some(k => k !== 'action')) throw Error('Unknown window action.');
    return Response.json(controls.action(body.action));
  } catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
}
