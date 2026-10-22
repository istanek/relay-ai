import { GET } from '../app/api/agent-settings/route.ts';

/** Fixture saves use the same observed revision as the editor; production refuses blind full replacements. */
export async function withSettingsRevision(request) {
  const body = await request.json(), current = await (await GET()).json();
  return new Request(request, { body: JSON.stringify({ revision: current.revision, ...body }) });
}
