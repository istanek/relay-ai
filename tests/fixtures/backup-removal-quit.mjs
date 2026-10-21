// The app quitting right after a deletion that asked for the backups too (tests/backup-chat-removal.test.mjs): the DELETE
// has answered, the worker thread rewriting the backups has not finished, and the process ends with it.
import { DELETE } from "../../app/api/conversations/[id]/route.ts";
const id = process.argv[2];
const response = await DELETE(new Request(`http://localhost/api/conversations/${id}?backups=1`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
process.exit(response.status === 200 ? 0 : 1);
