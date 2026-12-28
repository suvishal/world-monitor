"use strict";
// Follows the device's light or dark setting until the visitor picks one.

const deviceIsDark = matchMedia("(prefers-color-scheme: dark)");

let chosenTheme = null; // for this visit, in case storage is blocked

function savedTheme() {
  try { return localStorage.getItem("theme") || chosenTheme; } catch { return chosenTheme; }
}

function applyTheme() {
  const theme = savedTheme() || (deviceIsDark.matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  const button = document.getElementById("theme");
  if (!button) return; // the page is still loading
  const other = theme === "dark" ? "light" : "dark";
  button.replaceChildren(icon(theme === "dark" ? "sun" : "moon"));
  button.setAttribute("aria-label", `Switch to ${other} mode`);
  cityMap.setTheme(theme);
}

applyTheme();
deviceIsDark.addEventListener("change", applyTheme);
document.addEventListener("DOMContentLoaded", () => {
  applyTheme();
  document.getElementById("theme").addEventListener("click", () => {
    chosenTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("theme", chosenTheme); } catch { /* chosenTheme still holds it */ }
    applyTheme();
  });
});
