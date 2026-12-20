import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite";
const api = "http://127.0.0.1:4173";
export default defineConfig({
  plugins: [tailwind()],
  server: { proxy: { "/api": api, "/media": api } },
});
