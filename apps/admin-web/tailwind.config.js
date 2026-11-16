import colors from "tailwindcss/colors.js";

const brand = {
  50: "#eef2ff",
  100: "#e0e7ff",
  200: "#c7d2fe",
  500: "#6366f1",
  600: "#4f46e5",
  700: "#4338ca",
  800: "#3730a3",
  900: "#312e81",
};

// Preserve the existing utility colors outside the console palette scope.
function consoleColors(palette, roles) {
  return Object.fromEntries(
    Object.entries(roles).map(([shade, role]) => {
      const rgb = palette[shade]
        .slice(1)
        .match(/../g)
        .map((channel) => parseInt(channel, 16))
        .join(" ");
      return [shade, `rgb(var(--console-${role}-rgb, ${rgb}) / <alpha-value>)`];
    }),
  );
}

const accentRoles = {
  50: "selected",
  100: "selected",
  200: "selection-line",
  300: "selection-line",
  400: "accent",
  500: "accent",
  600: "accent",
  700: "accent-strong",
  800: "accent-strong",
  900: "accent-strong",
};

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
    // 编辑器 chrome（表格导轨/气泡菜单/取色面板等）在共享包里用 Tailwind
    // 工具类组织布局；不扫描包源码会丢掉 pointer-events-auto、任意定位值
    // 等未在 admin-web 出现的类，导致控件错位且无法点击。
    "../../packages/kdoc-editor/src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          '"Segoe UI"',
          "Roboto",
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei"',
          "sans-serif",
        ],
        mono: [
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Monaco",
          "Consolas",
          "monospace",
        ],
      },
      colors: {
        surface: "rgb(var(--console-surface-rgb, 255 255 255) / <alpha-value>)",
        brand: consoleColors(
          brand,
          Object.fromEntries(
            Object.keys(brand).map((shade) => [shade, accentRoles[shade]]),
          ),
        ),
        indigo: consoleColors(colors.indigo, accentRoles),
        slate: consoleColors(colors.slate, {
          50: "canvas",
          100: "hover",
          200: "line",
          300: "control-line",
          400: "muted",
          500: "muted",
          600: "secondary",
          700: "secondary",
          800: "ink",
          900: "ink",
          950: "ink",
        }),
      },
    },
  },
  plugins: [],
};
