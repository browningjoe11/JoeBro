import "@testing-library/jest-dom/vitest";

// Saved My Day copies (L2d) and offline sign-in live in localStorage: start every test without them.
beforeEach(() => {
  if (typeof localStorage === "undefined") return;
  for (const k of Object.keys(localStorage)) if (k.startsWith("joebros.myday.") || k.startsWith("joebros.offline.")) localStorage.removeItem(k);
});
