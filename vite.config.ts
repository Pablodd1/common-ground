import devServer from "@hono/vite-dev-server"
import path from "path"
const __dirname = import.meta.dirname
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const htmlBrandPlugin = {
  name: "html-brand-title",
  transformIndexHtml(html: string) {
    const title = (process.env.APP_NAME ?? "").trim() || "Unitec Familia";
    const escaped = title.replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch),
    );
    return html.replace(/<title>[^<]*<\/title>/, `<title>${escaped}</title>`);
  },
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    htmlBrandPlugin,
    devServer({ entry: "server/app.ts", exclude: [/^\/(?!api\/).*$/] }),
    react()],
  server: {
    port: 3000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@contracts": path.resolve(__dirname, "./contracts"),
      "@db": path.resolve(__dirname, "./db"),
      "db": path.resolve(__dirname, "./db"),
    },
  },
  envDir: path.resolve(__dirname),
  build: {
    outDir: path.resolve(__dirname, "dist/public"),
    emptyOutDir: true,
  },
});
