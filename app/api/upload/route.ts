import { extract } from "@/lib/extract";
import type { Attachment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Files land here before the message is sent, so the reading happens once and
 * the result is what gets stored and re-sent. A scan read at upload time means
 * reopening the conversation later does not re-run a vision model.
 */
export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected a multipart form." }, { status: 400 });
  }

  const files = form.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (!files.length) {
    return Response.json({ error: "No files in the request." }, { status: 400 });
  }

  const attachments: Attachment[] = [];
  const failures: string[] = [];

  for (const file of files) {
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      attachments.push(...(await extract(file.name, file.type, bytes)));
    } catch (error) {
      // One unreadable file should not lose the others.
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  return Response.json({ attachments, failures });
}
