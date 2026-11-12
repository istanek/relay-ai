import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { sourcePageIssue } from "../lib/review/sourcePageQuality.ts";
import { fetchPage } from "../lib/tools/search.ts";

const originalFetch = globalThis.fetch, originalRender = globalThis.__sparkChatRenderPage;
afterEach(() => { globalThis.fetch = originalFetch; globalThis.__sparkChatRenderPage = originalRender; });

// fetchPage makes its own pinned requests now (lib/tools/pageFetch.ts). These play them through the fetch mocks below:
// every name has a public address, and a mocked response that says it came from another URL arrives as a redirect.
mock.method(dns, "lookup", async () => [{ address: "140.82.121.4", family: 4 }]);
const viaFetch = (url, _options, callback) => {
  const request = new EventEmitter();
  request.end = async () => {
    try {
      const response = await globalThis.fetch(String(url)), moved = response.url && response.url !== String(url);
      const body = Readable.from(moved ? [] : [Buffer.from(await response.arrayBuffer())]);
      callback(Object.assign(body, { statusCode: moved ? 302 : response.status, headers: moved ? { location: response.url } : Object.fromEntries(response.headers) }));
    } catch (error) { request.emit("error", error); }
  };
  return request;
};
mock.method(https, "request", viaFetch);
mock.method(http, "request", viaFetch);

const sourceUrl = "https://github.com/example/project/blob/main/docs/build.md";
const outageText = "We're having a really bad day.\n\nThe Unicorns have taken over. We're doing our best to get them under control and get GitHub back up and running.\n\nContact Support —\nGitHub Status —\n@githubstatus";
const outage = { url: sourceUrl, title: "Unicorn! · GitHub", text: outageText };
const login = { url: "https://github.com/login?return_to=%2Fexample%2Fproject", title: "Sign in to GitHub · GitHub",
  text: "Sign in to GitHub Username or email address Password Forgot password? Sign in New to GitHub? Create an account." };
const challenge = { url: "https://example.com/source", title: "Just a moment...",
  text: "example.com Verifying you are human. This may take a few seconds. example.com needs to review the security of your connection before proceeding. Ray ID: example-id Performance & security by Cloudflare" };
const html = page => `<!doctype html><html><head><title>${page.title}</title></head><body><main>${page.text.replace(/\n/g, "<br>")}</main></body></html>`;
function mockPage(page, status = 200, type = "text/html") {
  const response = new Response(type === "text/html" ? html(page) : page.text, { status, headers: { "content-type": type } });
  Object.defineProperty(response, "url", { value: page.url });
  return response;
}

test("the exact GitHub outage signature is rejected even though the requested source URL looks valid", () => {
  assert.equal(sourcePageIssue(outage)?.code, "provider_outage");
  assert.equal(sourcePageIssue({ ...outage, text: outageText.replaceAll("'", "’").replace(/\n/g, " ") })?.code, "provider_outage");
  assert.match(sourcePageIssue(outage).message, /outage page instead of the requested source/);
});

test("GitHub outage detection needs the known host, exact page title and outage body together", () => {
  for (const page of [
    { ...outage, url: "https://github.com.example.net/source" },
    { ...outage, url: "https://docs.github.com/en/unicorn-error" },
    { ...outage, title: "Troubleshooting the Unicorn error · GitHub" },
    { ...outage, text: `The documentation describes this error: ${outageText}` },
    { ...outage, text: "We're having a really bad day. This sentence is a quotation in a test." },
    { ...outage, text: "The Unicorns have taken over. This is a release codename." },
  ]) assert.equal(sourcePageIssue(page), null);
});

test("a redirected GitHub sign-in form is unavailable source content", () => {
  assert.equal(sourcePageIssue(login)?.code, "authentication_required");
  for (const page of [
    { ...login, url: "https://github.com/example/project/blob/main/login.md" },
    { ...login, title: "Sign-in integration guide · GitHub" },
    { ...login, text: "Instructions on creating an account." },
    { ...login, url: "https://example.com/login" },
  ]) assert.equal(sourcePageIssue(page), null);
});

test("known browser verification interstitials require their title and opening body signature", () => {
  assert.equal(sourcePageIssue(challenge)?.code, "browser_challenge");
  assert.equal(sourcePageIssue({ ...challenge, title: "Just a moment…", text: "Enable JavaScript and cookies to continue" })?.code, "browser_challenge");
  assert.equal(sourcePageIssue({ ...challenge, text: "Verify you are human by completing the action below. Ray ID: demo Cloudflare" })?.code, "browser_challenge");
  for (const page of [
    { ...challenge, title: "Cloudflare troubleshooting" },
    { ...challenge, text: `This guide quotes a challenge page: ${challenge.text}` },
    { ...challenge, text: "Verifying you are human is part of our user study." },
    { ...challenge, text: "An application can ask: Enable JavaScript and cookies to continue." },
    { ...challenge, text: "The release documents GPU support." },
  ]) assert.equal(sourcePageIssue(page), null);
});

test("invalid or incomplete historical payloads do not trigger invented quality diagnoses", () => {
  for (const page of [{}, { ...outage, url: "not a URL" }, { ...outage, url: "file:///tmp/a" },
    { ...outage, url: "https://user:password@github.com/source" }, { ...outage, title: null }, { ...outage, text: {} }]) {
    assert.equal(sourcePageIssue(page), null);
  }
});

test("quality reasons never echo provider text, URL queries or credentials", () => {
  const page = { ...outage, url: `${sourceUrl}?token=fixture-private-token`, text: `${outageText} fixture-private-token` };
  const issue = sourcePageIssue(page);
  assert.equal(issue.code, "provider_outage");
  assert.ok(!issue.message.includes("fixture-private-token"));
  assert.ok(!issue.message.includes(sourceUrl));
});

test("fetchPage rejects an HTTP 200 outage without needing scripts or a large body", async () => {
  let calls = 0;
  globalThis.__sparkChatRenderPage = undefined;
  globalThis.fetch = async () => { calls += 1; return mockPage(outage); };
  await assert.rejects(fetchPage(sourceUrl), /GitHub returned an outage page/);
  assert.equal(calls, 1);
});

test("the existing render fallback can recover from an outage with a shorter genuine page", async () => {
  let renderCalls = 0, fetchCalls = 0;
  const recovered = { url: sourceUrl, title: "Build instructions", text: "Build with CMake." };
  globalThis.fetch = async () => { fetchCalls += 1; return mockPage(outage); };
  globalThis.__sparkChatRenderPage = async url => { renderCalls += 1; assert.equal(url, sourceUrl); return { html: html(recovered), url }; };
  const result = await fetchPage(sourceUrl);
  assert.equal(result.text, recovered.text);
  assert.equal(result.title, recovered.title);
  assert.equal(result.rendered, true);
  assert.equal(fetchCalls, 1);
  assert.equal(renderCalls, 1);
});

test("a longer rendered outage still fails instead of superseding an unavailable source", async () => {
  let renderCalls = 0;
  globalThis.fetch = async () => mockPage(outage);
  globalThis.__sparkChatRenderPage = async () => {
    renderCalls += 1;
    return { html: html({ ...outage, text: `${outageText}\nAdditional outage status details.` }), url: sourceUrl };
  };
  await assert.rejects(fetchPage(sourceUrl), /outage page/);
  assert.equal(renderCalls, 1);
});

test("HTTP redirects to a login page cannot be archived as the requested source", async () => {
  globalThis.fetch = async () => mockPage(login);
  globalThis.__sparkChatRenderPage = undefined;
  await assert.rejects(fetchPage(sourceUrl), /sign-in page/);
});

test("a rendered login form does not count as a successful recovery from HTTP failure", async () => {
  globalThis.fetch = async () => mockPage({ url: sourceUrl, title: "Unavailable", text: "Temporary error" }, 503);
  globalThis.__sparkChatRenderPage = async () => ({ html: html(login), url: login.url });
  await assert.rejects(fetchPage(sourceUrl), /sign-in page/);
});

test("browser challenge pages cannot be accepted after either direct fetch or rendering", async () => {
  globalThis.fetch = async () => mockPage(challenge);
  globalThis.__sparkChatRenderPage = async () => ({ html: html({ ...challenge, text: `${challenge.text} More verification details.` }), url: challenge.url });
  await assert.rejects(fetchPage(challenge.url), /browser verification page/);
});

test("a render failure does not erase an already usable plain page", async () => {
  const valid = { url: sourceUrl, title: "Build guide", text: "Use the documented CMake build options." };
  globalThis.fetch = async () => {
    const response = new Response(`${html(valid)}<script>/* some enhancement */</script>`, { headers: { "content-type": "text/html" } });
    Object.defineProperty(response, "url", { value: sourceUrl });
    return response;
  };
  globalThis.__sparkChatRenderPage = async () => ({ html: html(outage), url: sourceUrl });
  const result = await fetchPage(sourceUrl);
  assert.equal(result.text, valid.text);
  assert.equal(result.rendered, false);
});

test("ordinary docs that quote provider errors and plain-text files keep their existing behavior", async () => {
  globalThis.__sparkChatRenderPage = undefined;
  const valid = { url: sourceUrl, title: "Troubleshooting GitHub errors", text: `A known provider error can say:\n\n${outageText}\n\nCheck the service status first.` };
  globalThis.fetch = async () => mockPage(valid);
  assert.equal((await fetchPage(sourceUrl)).title, valid.title);
  globalThis.fetch = async () => mockPage({ ...valid, text: outageText }, 200, "text/plain");
  assert.equal((await fetchPage(sourceUrl)).text, outageText);
});

test("cancellation during the render fallback retains the caller's AbortError", async () => {
  const controller = new AbortController();
  globalThis.fetch = async () => mockPage(outage);
  globalThis.__sparkChatRenderPage = async () => { controller.abort(); throw controller.signal.reason; };
  await assert.rejects(fetchPage(sourceUrl, controller.signal), { name: "AbortError" });
});
