import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// Served under /portal/ on the hospital server (23 Dec 2026): the pages, their files and the API all live there.
export default defineConfig({
  base: "/portal/",
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["favicon.ico", "royan-logo.png"],
      manifest: {
        name: "Royan Patient Portal",
        short_name: "Royan Portal",
        description: "Royan Hospital Patient Portal — view appointments, results, and pay bills",
        theme_color: "#0ea5e9",
        background_color: "#ffffff",
        display: "standalone",
        start_url: "/portal/",
        scope: "/portal/",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
    }),
  ],
  server: {
    port: 5174,
    proxy: {
      "/portal/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/portal\/api/, ""),
      },
    },
  },
  build: {
    outDir: "dist",
  },
});
