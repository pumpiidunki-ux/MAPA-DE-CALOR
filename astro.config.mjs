import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

// En GitHub Actions, configure-pages aporta SITE_URL y BASE_PATH (p. ej. /MAPA-DE-CALOR).
export default defineConfig({
  output: 'static',
  site: process.env.SITE_URL || undefined,
  base: process.env.BASE_PATH || '/',
  vite: { plugins: [tailwindcss()] },
});
