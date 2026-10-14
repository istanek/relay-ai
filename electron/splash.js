// The splash's own movement. A separate file rather than an inline script so the page can keep
// script-src 'self' instead of allowing inline code.
//
// Two sources of movement. Real milestones arrive from the main process, which knows when the server
// answered and when the first page is ready. Between them the bar creeps, so a slow start still looks
// alive - and it stops short of the end, because only the main process knows it has arrived.
const bar = document.getElementById("bar");
const stage = document.getElementById("stage");
document.getElementById("version").textContent = new URLSearchParams(location.search).get("version") || "";
if (new URLSearchParams(location.search).get("portable") === "1") {
  document.title = "Fixer";
  document.getElementById("app-name").textContent = "Fixer";
  document.getElementById("app-description").textContent = "Your portable computer assistant";
  document.querySelector(".mark svg").setAttribute("hidden", "");
  const icon = document.getElementById("fixer-icon");
  icon.src = "../build/fixer-icon.png";
  icon.hidden = false;
}
let shown = 0;
let target = 8;

const paint = () => { bar.style.width = shown.toFixed(1) + "%"; };

setInterval(() => {
  const ceiling = Math.min(target, 92);
  if (shown < ceiling) { shown += Math.max(0.25, (ceiling - shown) * 0.08); paint(); }
}, 180);

window.sparkSplash = {
  ready: (async () => {
    await document.fonts.ready;
    const icon = document.getElementById("fixer-icon");
    if (!icon.hidden) {
      try { await icon.decode(); }
      catch {
        // A missing local icon must not leave startup blank or wait forever.
        icon.hidden = true;
        document.querySelector(".mark svg").removeAttribute("hidden");
      }
    }
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })(),
  set(percent, label) {
    target = Math.max(target, percent);
    if (percent >= 100) { shown = 100; paint(); }
    if (label) stage.textContent = label;
  },
  version(text) { document.getElementById("version").textContent = text; },
};

window.sparkSplash.set(8, "Starting the local server…");
