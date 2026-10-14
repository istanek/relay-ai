/** The main window is the chat shell, not a viewer for generated pages or API responses. */
export function protectAppNavigation(contents, origin, openExternal, shellPath = "/") {
  const urlOf = value => { try { return new URL(value); } catch { return null; } };
  const shellPage = value => {
    const url = urlOf(value);
    return url?.origin === origin && url.pathname === shellPath && !url.username && !url.password;
  };
  const external = value => {
    const url = urlOf(value);
    if (url && url.origin !== origin && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password) void openExternal(value);
  };
  contents.on("will-navigate", (event, value) => { if (!shellPage(value)) { event.preventDefault(); external(value); } });
  contents.on("will-redirect", (event, value) => { if (!shellPage(value)) event.preventDefault(); });
  contents.on("will-attach-webview", event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => { external(url); return { action: "deny" }; });
}
