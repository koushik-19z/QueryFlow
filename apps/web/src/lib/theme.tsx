import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Theme = "light" | "dark";
export const THEME_KEY = "qf.theme";
/** Set to "1" by Settings > Appearance > "Same as device". */
export const FOLLOW_DEVICE_KEY = "qf.theme.followDevice";

function followsDevice(): boolean {
  try {
    return window.localStorage.getItem(FOLLOW_DEVICE_KEY) === "1";
  } catch {
    return false;
  }
}

function deviceQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
}

interface ThemeContextValue {
  theme: Theme;
  setTheme(theme: Theme): void;
  toggleTheme(): void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function initialTheme(): Theme {
  if (followsDevice()) return deviceQuery()?.matches ? "dark" : "light";
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // ignore
  }
  // Light is the default for first visits; the toggle stores an explicit choice.
  return "light";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(initialTheme);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    // Flip the class before re-rendering so components that read resolved tokens (charts) see the new values.
    document.documentElement.classList.toggle("dark", next === "dark");
    setThemeState(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  // While "Same as device" is chosen, follow device changes on every page.
  useEffect(() => {
    const query = deviceQuery();
    if (!query) return;
    const apply = () => {
      if (followsDevice()) setTheme(query.matches ? "dark" : "light");
    };
    query.addEventListener?.("change", apply);
    return () => query.removeEventListener?.("change", apply);
  }, [setTheme]);

  // The top-bar toggle is an explicit choice: it stops following the device.
  const toggleTheme = useCallback(() => {
    try {
      window.localStorage.setItem(FOLLOW_DEVICE_KEY, "0");
    } catch {
      // ignore
    }
    setTheme(theme === "dark" ? "light" : "dark");
  }, [theme, setTheme]);

  const value = useMemo(() => ({ theme, setTheme, toggleTheme }), [theme, setTheme, toggleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>.");
  return ctx;
}
