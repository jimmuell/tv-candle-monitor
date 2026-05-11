// electron/button/app.js — floating button renderer
//
// Drag is OS-native via -webkit-app-region: drag on the body (see styles.css).
// The inner .fab is no-drag for clicks. Cursor is set via CSS only — JS
// cursor toggling caused intermittent display issues on macOS.

const fab = document.getElementById("fab");
const dot = document.getElementById("dot");

fab.addEventListener("click", () => {
  window.api.click();
});

window.api.onSetIndicator(({ unseen }) => {
  dot.classList.toggle("show", !!unseen);
});
window.api.onSetActive(({ active }) => {
  fab.classList.toggle("active", !!active);
});
