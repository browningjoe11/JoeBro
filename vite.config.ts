/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { precacheUrls, serviceWorkerSource } from "./src/core/pwa/serviceWorker.ts";

/** Writes /sw.js (chunk L2c) listing this build's files, so the installed app opens with no signal. */
function serviceWorker(): Plugin {
  return {
    name: "joebros-service-worker",
    apply: "build",
    generateBundle(_options, bundle) {
      this.emitFile({ type: "asset", fileName: "sw.js", source: serviceWorkerSource(precacheUrls(Object.keys(bundle))) });
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
  },
});
