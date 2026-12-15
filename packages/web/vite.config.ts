import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const SERVER = process.env.LETSGAME_SERVER ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    // Listen on the LAN so phones on the same Wi-Fi can open the dev server.
    host: true,
    port: 5173,
    proxy: {
      "/ws": { target: SERVER, ws: true },
    },
  },
});
