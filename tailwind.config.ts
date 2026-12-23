import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./popup.html', './options.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#090A0C',
        surface: '#111317',
        well: '#0C0D10',
        ink: {
          primary: '#F2F4F7',
          secondary: '#7E8694',
          muted: '#4E5563',
        },
        veil: {
          emerald: '#10B981',
          amber: '#F59E0B',
          slate: '#64748B',
        },
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      boxShadow: {
        machined: 'inset 0 1px 0 rgba(255, 255, 255, 0.05)',
        'machined-strong': 'inset 0 1px 0 rgba(255, 255, 255, 0.08)',
      },
      borderColor: {
        hairline: 'rgba(255, 255, 255, 0.07)',
        'hairline-soft': 'rgba(255, 255, 255, 0.05)',
        'hairline-strong': 'rgba(255, 255, 255, 0.12)',
      },
    },
  },
  plugins: [],
};

export default config;
