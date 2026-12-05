/** @type {import('tailwindcss').Config} */
const withAlpha = (name) => `rgb(var(${name}) / <alpha-value>)`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // Semantic tokens (values in src/index.css, switch with the `dark` class on <html>)
        canvas: withAlpha("--qf-canvas"),
        surface: withAlpha("--qf-surface"),
        raised: withAlpha("--qf-raised"),
        sunken: withAlpha("--qf-sunken"),
        line: withAlpha("--qf-line"),
        "line-strong": withAlpha("--qf-line-strong"),
        fg: withAlpha("--qf-fg"),
        muted: withAlpha("--qf-muted"),
        subtle: withAlpha("--qf-subtle"),
        accent: withAlpha("--qf-accent"),
        "accent-hover": withAlpha("--qf-accent-hover"),
        "accent-fg": withAlpha("--qf-accent-fg"),
        "accent-soft": withAlpha("--qf-accent-soft"),
        success: withAlpha("--qf-success"),
        "success-soft": withAlpha("--qf-success-soft"),
        warning: withAlpha("--qf-warning"),
        "warning-soft": withAlpha("--qf-warning-soft"),
        danger: withAlpha("--qf-danger"),
        "danger-soft": withAlpha("--qf-danger-soft"),
        info: withAlpha("--qf-info"),
        "info-soft": withAlpha("--qf-info-soft"),
      },
      fontFamily: {
        sans: [
          "Inter",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "Noto Sans",
          "Noto Sans Bengali",
          "sans-serif",
        ],
        mono: ["JetBrains Mono", "Cascadia Code", "ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem" }],
      },
      boxShadow: {
        card: "0 1px 2px 0 rgb(0 0 0 / 0.04), 0 1px 3px 0 rgb(0 0 0 / 0.06)",
        pop: "0 10px 30px -8px rgb(0 0 0 / 0.25), 0 4px 10px -4px rgb(0 0 0 / 0.15)",
      },
      keyframes: {
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "pop-in": { from: { opacity: "0", transform: "translateY(4px) scale(0.98)" }, to: { opacity: "1", transform: "none" } },
        "slide-in": { from: { transform: "translateX(100%)" }, to: { transform: "none" } },
      },
      animation: {
        "fade-in": "fade-in 120ms ease-out",
        "pop-in": "pop-in 140ms ease-out",
        "slide-in": "slide-in 180ms ease-out",
      },
    },
  },
  plugins: [],
};
