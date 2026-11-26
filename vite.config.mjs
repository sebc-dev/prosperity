import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// UI du spike MCP Apps : un seul fichier HTML autonome (SDK ext-apps intégré), servi par la ressource
// `ui://prosperity/spike.html`. Rien n'est chargé depuis le réseau à l'exécution.
export default defineConfig({
  root: 'ui/spike',
  plugins: [viteSingleFile()],
  build: {
    outDir: '../dist/spike',
    emptyOutDir: true,
  },
});
