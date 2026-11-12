import { extract } from "@/lib/prompt/extract";
import { saveFailure, stashUpload, uploadName } from "@/lib/prompt/attachmentFiles";
import { harnessSettings } from "@/lib/storage/harnessSettings";
import { log } from "@/lib/platform/log";
import type { Attachment } from "@/lib/types";
import { isPortableFixer } from "@/lib/integrations/portableFixer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Files land here before the message is sent, so the reading happens once and
 * the result is what gets stored and re-sent. A scan read at upload time means
 * reopening the conversation later does not re-run a vision model. The original
 * bytes wait in the profile until the message is sent, which saves them into the
 * workspace (lib/prompt/attachmentFiles.ts) or drops them: the setting at that moment
 * decides, so switching it on before sending still saves the file.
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
  if (isPortableFixer() && (files.length > 20 || files.some(file => !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type) || file.size > 10 * 1024 * 1024)
    || files.reduce((total, file) => total + file.size, 0) > 20 * 1024 * 1024)) {
    return Response.json({ error: "Attach PNG, JPEG, WebP or GIF images only (10 MB per image, 20 MB total, at most 20 images)." }, { status: 400 });
  }

  // The composer marks pasted pictures: those arrive as "image.png" and get a readable name instead.
  const clipboard = form.get("source") === "clipboard";
  const saving = harnessSettings().saveAttachments;
  const attachments: Attachment[] = [];
  const failures: string[] = [];

  for (const file of files) {
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const name = uploadName(file.name, file.type, clipboard);
      const read = await extract(name, file.type, bytes);
      let upload: string | undefined;
      try { upload = await stashUpload(name, file.type, bytes); }
      catch (error) {
        // The attachment still works; only its copy in the workspace is lost, which matters while saving is on.
        log("warn", "attachments.stash_failed", { code: (error as NodeJS.ErrnoException).code ?? "" });
        if (saving) failures.push(`${name} can be sent, but not saved in the workspace: ${saveFailure(error)}`);
      }
      attachments.push(...read.map(item => upload ? { ...item, upload } : item));
    } catch (error) {
      // One unreadable file should not lose the others.
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }

  return Response.json({ attachments, failures });
}
