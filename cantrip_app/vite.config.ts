import { readFileSync, watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ViteDevServer } from "vite";

const directory = path.dirname(fileURLToPath(import.meta.url));

export function localServerStartup(stateFile?: string): Plugin {
  const install = ({ middlewares }: Pick<ViteDevServer, "middlewares">) => {
    if (!stateFile) return;
    middlewares.use((request, response, next) => {
      if (
        request.method !== "GET" ||
        request.url !== "/__cantrip_devtop/server-startup"
      ) {
        next();
        return;
      }
      const filename = path.basename(stateFile);
      let lastState: string | undefined;
      const sendState = () => {
        try {
          const state = readFileSync(stateFile, "utf8");
          if (state === lastState) return;
          lastState = state;
          response.write(`data: ${state}\n\n`);
        } catch {
          // The launcher may not have published its first state yet.
        }
      };
      let watcher;
      try {
        watcher = watch(path.dirname(stateFile), (_event, changed) => {
          if (!changed || changed === filename) sendState();
        });
      } catch {
        response.writeHead(503).end();
        return;
      }
      watcher.once("error", () => response.end());
      response.once("close", () => watcher.close());
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
      });
      response.write("retry: 5000\n\n");
      sendState();
    });
  };
  return {
    name: "cantrip-local-server-startup",
    configureServer: install,
    configurePreviewServer: install,
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    localServerStartup(process.env.CANTRIP_DEVTOP_SERVER_STATE_FILE),
  ],
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["@xterm/addon-fit", "@xterm/xterm"],
  },
  resolve: {
    alias: {
      "@": path.resolve(directory, "src"),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        changeOrigin: true,
        target:
          process.env.CANTRIP_DEVTOP_QA_SERVER_ORIGIN ??
          "http://127.0.0.1:4310",
        ws: true,
      },
    },
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
