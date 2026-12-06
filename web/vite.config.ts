import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig(({ mode }) => {
  const isSingle = mode === "singlefile";
  return {
    base: "./",
    plugins: [
      react(),
      tailwindcss(),
      ...(isSingle ? [viteSingleFile()] : []),
    ],
    build: {
      outDir: isSingle ? "../docs/app_dist" : "dist",
      emptyOutDir: true,
      chunkSizeWarningLimit: 1200,
    },
    test: {
      environment: "node",
      include: ["src/**/*.test.ts"],
    },
  };
});
