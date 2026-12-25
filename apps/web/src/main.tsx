import '@rxf/ui/tokens.css';
import './global.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadLocale } from './i18n.ts';

const container = document.getElementById('root');
if (!container) throw new Error('index.html is missing #root');
const root = createRoot(container);

// Not a top-level `await`: that makes Vite split the entry, and `pnpm size` measures a single file.
loadLocale()
  // Without the English texts, German ones are better than an empty page.
  .catch((error: unknown) => console.error('the language could not be loaded', error))
  .then(() =>
    root.render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient()}>
          <App />
        </QueryClientProvider>
      </StrictMode>,
    ),
  );
