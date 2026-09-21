// Imported only by the isolated UI smoke server. Production keeps the fixed
// Ollama endpoint; a test fixture must never use a real account or search quota.
const target = new URL(process.env.SPARK_TEST_OLLAMA_SEARCH_URL);
if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") throw new Error("Search mock must use loopback HTTP.");
const original = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  return original(url === "https://ollama.com/api/web_search" ? target : input, init);
};
