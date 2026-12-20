// Runs before the page is drawn so the saved theme never flashes.
(() => {
  try {
    const theme = JSON.parse(localStorage.getItem("hq-settings") || "{}").theme;
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch { /* storage unavailable: follow the phone's setting */ }
})();
