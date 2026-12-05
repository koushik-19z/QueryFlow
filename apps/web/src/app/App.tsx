// Self-hosted variable font (no CDN). Latin + Latin-ext subsets load on demand via unicode-range;
// Bangla text falls back to Noto Sans Bengali / the system font (see tailwind.config.js).
import "@fontsource-variable/plus-jakarta-sans/wght.css";
import { AppProviders } from "./providers";
import { AppRouter } from "./router";

export default function App() {
  return (
    <AppProviders>
      <AppRouter />
    </AppProviders>
  );
}
