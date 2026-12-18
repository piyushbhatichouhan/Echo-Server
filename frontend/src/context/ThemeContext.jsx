import { createContext, useContext, useState, useEffect } from "react";

export const THEMES = [
  {
    id: "dark-grey",
    name: "Graphite",
    subtitle: "Neutral Slate",
    description: "Matte charcoal surfaces with crisp ice-blue controls",
    accentColor: "#38bdf8",
    primaryColor: "#0a0c10",
    cardColor: "#11141a",
    textColor: "#f3f4f6",
  },
  {
    id: "amber-brown",
    name: "Espresso",
    subtitle: "Warm Stone",
    description: "Dark umber surfaces with restrained amber accents",
    accentColor: "#e09132",
    primaryColor: "#110e0c",
    cardColor: "#1a1613",
    textColor: "#f5f1ec",
  },
  {
    id: "light-white",
    name: "Porcelain",
    subtitle: "Daylight Studio",
    description: "High-contrast light canvas with slate borders and cobalt actions",
    accentColor: "#2563eb",
    primaryColor: "#f6f8fa",
    cardColor: "#ffffff",
    textColor: "#0f172a",
  },
  {
    id: "neon-blue",
    name: "Midnight",
    subtitle: "Cobalt Console",
    description: "Deep navy infrastructure surfaces with crisp cobalt blue accents",
    accentColor: "#3b82f6",
    primaryColor: "#080d17",
    cardColor: "#0f172a",
    textColor: "#f1f5f9",
  },
];

const THEME_STORAGE_KEY = "echoserver_theme";
const DEFAULT_THEME = "dark-grey";

const ThemeContext = createContext({
  theme: DEFAULT_THEME,
  setTheme: () => {},
  themes: THEMES,
  currentThemeInfo: THEMES[0],
});

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(() => {
    try {
      const stored =
        localStorage.getItem("echoserver_theme") ||
        localStorage.getItem("echohub_theme");
      if (stored && THEMES.some((t) => t.id === stored)) {
        return stored;
      }
    } catch {
      // localStorage may fail in private mode
    }
    return DEFAULT_THEME;
  });

  const setTheme = (newTheme) => {
    if (!THEMES.some((t) => t.id === newTheme)) return;
    setThemeState(newTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, newTheme);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    document.body.setAttribute("data-theme", theme);
  }, [theme]);

  const currentThemeInfo = THEMES.find((t) => t.id === theme) || THEMES[0];

  return (
    <ThemeContext.Provider
      value={{
        theme,
        setTheme,
        themes: THEMES,
        currentThemeInfo,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}

export default ThemeContext;
