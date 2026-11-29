/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{astro,html,js,jsx,md,mdx,svelte,ts,tsx,vue}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: '#111111',
          dark: '#000000',
          light: '#3D3D3D',
        },
        accent: '#111111',
        surface: {
          light: '#FFFFFF',
          card: '#F7F7F7',
          border: '#E6E6E6',
        },
        text: {
          primary: '#111111',
          secondary: '#4F4F4F',
          muted: '#8A8A8A',
        },
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
      },
      maxWidth: {
        'content': '1200px',
      },
      borderRadius: {
        'card': '12px',
      },
      boxShadow: {
        'card': '0 1px 2px rgba(17, 17, 17, 0.04)',
        'card-hover': '0 14px 32px rgba(17, 17, 17, 0.08)',
      },
      typography: {
        DEFAULT: {
          css: {
            lineHeight: '1.75',
            h1: { lineHeight: '1.3' },
            h2: { lineHeight: '1.3' },
            h3: { lineHeight: '1.4' },
          },
        },
      },
    },
  },
  plugins: [],
};