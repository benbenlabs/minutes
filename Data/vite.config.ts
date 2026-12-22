import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { nitro } from "nitro/vite";

// The JSON fallback and browser manifest share one fixed identity. Their fixed files
// come from public/ and are independent of Host and X-Forwarded-Host.
const boundary = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};
const manifest = {
  headers: {
    ...boundary,
    "Content-Type": "application/manifest+json; charset=utf-8",
    "Cache-Control": "no-cache",
  },
};

export default defineConfig(({ command, isPreview }) => {
  const render = command === "build" || isPreview;
  return {
    server: { host: "127.0.0.1", port: 8080, strictPort: true },
    preview: { host: "127.0.0.1", port: 8081, strictPort: true, headers: boundary },
    resolve: { tsconfigPaths: true },
    plugins: [
      tailwind(),
      tanstackStart(),
      render && nitro({
        preset: "node-server",
        serverDir: false,
        routeRules: {
          "/**": { headers: { ...boundary, "Cache-Control": "no-cache" } },
          "/app/manifest.json": manifest,
          "/app/manifest.webmanifest": manifest,
        },
      }),
      react(),
    ],
  };
});
