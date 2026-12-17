import { writeFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  // Relative assets work both at localhost and under a GitHub Pages project path.
  base: "./",
  plugins: [
    {
      name: "write-nojekyll",
      closeBundle() {
        writeFileSync("dist/.nojekyll", "");
      },
    },
  ],
});
