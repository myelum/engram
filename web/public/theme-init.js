// Applies a saved theme before first paint, so the page never flips colours after it shows.
try {
  const saved = localStorage.getItem("engram-theme");
  if (saved === "dark" || saved === "light") document.documentElement.dataset.theme = saved;
} catch {}
