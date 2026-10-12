export type SourcePageIssue = {
  code: "provider_outage" | "authentication_required" | "browser_challenge";
  message: string;
};

/** Known interstitial signatures only. A null result does not establish that a page is good evidence. */
export function sourcePageIssue(page: { url?: unknown; title?: unknown; text?: unknown }): SourcePageIssue | null {
  if (typeof page.url !== "string" || typeof page.title !== "string" || typeof page.text !== "string") return null;
  let url: URL;
  try { url = new URL(page.url); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  const title = page.title.replace(/\s+/gu, " ").trim();
  const text = page.text.replace(/[’‘]/gu, "'").replace(/\s+/gu, " ").trim();

  if (/^(?:www\.)?github\.com$/iu.test(url.hostname)) {
    if (/^Unicorn!\s*·\s*GitHub$/iu.test(title)
      && /^We're having a really bad day\./iu.test(text)
      && /The Unicorns have taken over\./iu.test(text)
      && /get GitHub back up and running\./iu.test(text)) {
      return { code: "provider_outage", message: "GitHub returned an outage page instead of the requested source. The source content could not be read." };
    }
    if (/^\/(?:login|session)\/?$/u.test(url.pathname) && /^Sign in to GitHub\s*·\s*GitHub$/iu.test(title)
      && /\bUsername or email address\b/iu.test(text) && /\bPassword\b/u.test(text) && /\bForgot password\?/iu.test(text)) {
      return { code: "authentication_required", message: "GitHub returned a sign-in page instead of the requested source. The source content could not be read." };
    }
  }

  // Cloudflare challenges are served on the requested site's host. Require both the exact
  // interstitial title and its opening/body markers; documentation that quotes them is not a wall.
  if (text.length <= 8000 && /^Just a moment(?:\.{3}|…)?$/iu.test(title)) {
    const withoutHost = text.startsWith(`${url.hostname} `) ? text.slice(url.hostname.length + 1) : text;
    if (/^Enable JavaScript and cookies to continue\.?$/iu.test(withoutHost)
      || (/^(?:Verifying you are human|Verify you are human|Checking your browser|Checking if the site connection is secure|Performing security verification)\b/iu.test(withoutHost)
        && /\bCloudflare\b/u.test(text) && /(?:security of your connection|Verification successful|Ray ID)/iu.test(text))) {
      return { code: "browser_challenge", message: "The site returned a browser verification page instead of the requested source. The source content could not be read." };
    }
  }
  return null;
}
