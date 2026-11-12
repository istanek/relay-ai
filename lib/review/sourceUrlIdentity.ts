/**
 * A narrow identity for two official views of one GitHub repository document.
 * main/master are mutable references: this is not proof of the same commit or
 * of identical contents at different fetch times. Other branch/tag names remain
 * exact-URL-only because a slash can make their ref/path boundary ambiguous.
 */
export function githubDocumentIdentity(value: string): string | null {
  if (value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
  // URL normalizes dot segments. Do not create an alias from a non-canonical path.
  const beforeFragment = value.split("#", 1)[0];
  // Check escapes before parsing: WHATWG URL erases encoded dot segments and
  // decodes encoded hostnames, so checking pathname afterward is too late.
  if (!/^https:\/\/[^/?#]+(?:\/|$)/iu.test(beforeFragment) || beforeFragment.includes("?") || beforeFragment.includes("%")
    || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(beforeFragment)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search) return null;
    // Encoded separators and ref/path boundaries stay exact-URL-only, including
    // double encoding. This deliberately declines even otherwise valid escapes.
    if (url.pathname.includes("%")) return null;
    const parts = url.pathname.slice(1).split("/");
    if (parts.some(part => !part)) return null;
    const [owner, repository] = parts;
    if (!owner || !repository || !/^[A-Za-z0-9_-]+$/u.test(owner) || !/^[A-Za-z0-9_.-]+$/u.test(repository)) return null;
    let ref: string, path: string[];
    if (url.hostname === "github.com" && parts[2] === "blob" && parts.length >= 5) {
      ref = parts[3]; path = parts.slice(4);
    } else if (url.hostname === "raw.githubusercontent.com" && parts.length >= 4) {
      ref = parts[2]; path = parts.slice(3);
    } else return null;
    if (ref !== "main" && ref !== "master" && !/^[a-f\d]{40}$/iu.test(ref)) return null;
    if (!path.length || path.some(part => part === "." || part === "..")) return null;
    return JSON.stringify([owner.toLowerCase(), repository.toLowerCase(), /^[a-f\d]{40}$/iu.test(ref) ? ref.toLowerCase() : ref, ...path]);
  } catch { return null; }
}

/** Only the conservative GitHub identities above; unrelated URLs never match. */
export function sameSourceDocument(left: string, right: string): boolean {
  const identity = githubDocumentIdentity(left);
  return identity !== null && identity === githubDocumentIdentity(right);
}
