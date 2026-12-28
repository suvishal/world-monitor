"use strict";
// Follows the device's light or dark setting until the visitor picks one.

const deviceIsDark = matchMedia("(prefers-color-scheme: dark)");

function savedTheme() {
  try { return localStorage.getItem("theme"); } catch { return null; } // storage can be blocked
}

function applyTheme() {
  const theme = savedTheme() || (deviceIsDark.matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  const button = document.getElementById("theme");
  if (button) button.textContent = theme === "dark" ? "☀️ Light" : "🌙 Dark";
}

applyTheme();
deviceIsDark.addEventListener("change", applyTheme);
document.addEventListener("DOMContentLoaded", () => {
  applyTheme();
  document.getElementById("theme").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    try { localStorage.setItem("theme", next); } catch { /* the choice lasts for this page only */ }
    document.documentElement.dataset.theme = next;
    document.getElementById("theme").textContent = next === "dark" ? "☀️ Light" : "🌙 Dark";
  });
});
