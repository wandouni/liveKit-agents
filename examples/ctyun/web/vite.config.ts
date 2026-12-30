import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // 相对路径，构建后可以放在内网任意子目录下
  base: "./",
  server: {
    port: 5173,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three"],
          livekit: ["livekit-client", "@livekit/components-react"],
        },
      },
    },
  },
});
