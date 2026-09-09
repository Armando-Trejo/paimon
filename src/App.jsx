import { useState, useEffect, lazy, Suspense, useCallback } from 'react';
import { Sun, Moon, ChevronLeft, Loader2 } from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import './index.css';

import Dashboard from './components/Dashboard';
import ToolCard from './components/ToolCard';
import { TOOL_CARDS } from './toolCatalog';
import RecentFiles from './components/RecentFiles';
import Settings from './components/Settings';
import BottomNav from './components/BottomNav';
import Sheet from './components/Sheet';
import AnimatedLogo from './components/AnimatedLogo';
import ErrorBoundary from './components/ErrorBoundary';

/* ─── HERRAMIENTAS (carga diferida) ───────────────────────────────────────────
   Con imports estáticos, abrir la app arrastraba TensorFlow.js, jsPDF e
   imagetracerjs aunque el usuario solo quisiera convertir un PNG. Cada
   herramienta es ahora su propio chunk y se descarga al abrirla.            */
const MagicEraser     = lazy(() => import('./components/MagicEraser'));
const Vectorizer      = lazy(() => import('./components/Vectorizer'));
const Upscaler        = lazy(() => import('./components/Upscaler'));
const FormatConverter = lazy(() => import('./components/FormatConverter'));

const TOOLS = {
  eraser:     { label: 'Magic Eraser', Component: MagicEraser },
  vectorizer: { label: 'Vectorizer',   Component: Vectorizer },
  upscaler:   { label: 'AI Upscaler',  Component: Upscaler },
  converter:  { label: 'Converter',    Component: FormatConverter },
};

const PRELOADERS = {
  eraser:     () => import('./components/MagicEraser'),
  vectorizer: () => import('./components/Vectorizer'),
  upscaler:   () => import('./components/Upscaler'),
  converter:  () => import('./components/FormatConverter'),
};

const VIEW_TITLES = { recent: 'Recientes', settings: 'Ajustes' };

/* ─── TÍTULO GRANDE ────────────────────────────────────────────────────────
   Cada pantalla mostraba su nombre DOS veces: pequeño en el header y grande
   como titular del contenido. En «Ajustes» se leía literalmente «Atrás ·
   Ajustes» y debajo «Ajustes».

   El patrón correcto (y el que usan iOS y Android) es un solo título: grande
   dentro del contenido, y en la barra solo cuando ese titular ya se ha ido
   con el scroll. Se resuelve con IntersectionObserver sobre el titular, no
   con un listener de scroll: no hay trabajo por frame.                     */
function useTitleScrolledOut(pageKey) {
  const [scrolledOut, setScrolledOut] = useState(false);

  /* Al cambiar de pantalla el titular nuevo esta arriba, asi que el nombre de
     la barra debe desaparecer YA. Se ajusta durante el render en lugar de en
     un efecto: en un efecto se veia un frame con el nombre de la pantalla
     anterior todavia en la barra. */
  const [renderedKey, setRenderedKey] = useState(pageKey);
  if (pageKey !== renderedKey) {
    setRenderedKey(pageKey);
    setScrolledOut(false);
  }

  useEffect(() => {
    let cleanup = null;
    // El titular se monta con el contenido nuevo; esperamos un frame.
    const raf = requestAnimationFrame(() => {
      const heading = document.querySelector('.main-content h2');
      if (!heading) return;
      const io = new IntersectionObserver(
        ([entry]) => setScrolledOut(!entry.isIntersecting),
        // El titular se considera fuera cuando pasa por detrás del header.
        { rootMargin: `-${56 + 8}px 0px 0px 0px`, threshold: 0 }
      );
      io.observe(heading);
      cleanup = () => io.disconnect();
    });
    return () => { cancelAnimationFrame(raf); cleanup?.(); };
  }, [pageKey]);

  return scrolledOut;
}

function ToolFallback() {
  return (
    <div className="loading-state" aria-live="polite">
      <Loader2 className="spinner" size={32} />
      <div>Cargando herramienta…</div>
    </div>
  );
}

/* ─── SPLASH ───────────────────────────────────────────────────────────────
   1,2 s. Antes eran 3,4 s encima de los 2 s del splash nativo de Capacitor:
   hasta 5,4 s mirando un logo antes de poder tocar nada.                   */
function SplashScreen({ onFinish }) {
  useEffect(() => {
    const t = setTimeout(onFinish, 1200);
    return () => clearTimeout(t);
  }, [onFinish]);

  return (
    <div className="splash-screen splash-exit" aria-hidden="true">
      <div className="splash-logo-container"><AnimatedLogo /></div>
      <span className="splash-name">Design Assistant</span>
    </div>
  );
}

/* ─── APP ─── */
export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [theme, setTheme]           = useState(() => localStorage.getItem('paimon_theme') || 'dark');
  const [view, setView]             = useState('home');       // home | recent | settings
  const [activeTool, setActiveTool] = useState(null);
  const [toolsOpen, setToolsOpen]   = useState(false);        // hoja del FAB

  /* Persist theme + sync StatusBar */
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('paimon_theme', theme);
    const color = theme === 'dark' ? '#08080c' : '#f4f4f8';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);

    if (Capacitor.isNativePlatform()) {
      import('@capacitor/status-bar').then(({ StatusBar, Style }) => {
        StatusBar.setBackgroundColor({ color }).catch(() => {});
        StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
        StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
      }).catch(() => {});
    }
  }, [theme]);

  /* Botón atrás nativo: cierra hoja → sale de herramienta → vuelve a Inicio */
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const listener = CapacitorApp.addListener('backButton', () => {
      if (toolsOpen)         setToolsOpen(false);
      else if (activeTool)   setActiveTool(null);
      else if (view !== 'home') setView('home');
      else CapacitorApp.exitApp();
    });
    return () => { listener.then(l => l.remove()); };
  }, [activeTool, view, toolsOpen]);

  const toggleTheme = () => setTheme(p => (p === 'dark' ? 'light' : 'dark'));

  const preloadTool = useCallback((id) => { PRELOADERS[id]?.().catch(() => {}); }, []);

  const openTool = useCallback((id) => {
    setToolsOpen(false);
    setActiveTool(id);
  }, []);

  const navigate = useCallback((next) => {
    setActiveTool(null);
    setView(next);
  }, []);

  const goBack = () => {
    if (activeTool) setActiveTool(null);
    else setView('home');
  };

  const ActiveTool = activeTool ? TOOLS[activeTool]?.Component : null;
  const showBack   = !!activeTool || view !== 'home';
  const pageName   = activeTool ? TOOLS[activeTool]?.label : VIEW_TITLES[view];

  /* El nombre aparece en la barra solo cuando el titular grande ya no se ve. */
  const titleScrolledOut = useTitleScrolledOut(`${view}:${activeTool}`);
  const headerName = titleScrolledOut ? pageName : null;

  return (
    <>
      {showSplash && <SplashScreen onFinish={() => setShowSplash(false)} />}

      <div className="neon-background" aria-hidden="true" />

      {/* ─── HEADER ─── */}
      <header className="app-header">
        <div className="header-left">
          {showBack ? (
            <button className="back-btn" onClick={goBack} aria-label="Volver">
              <ChevronLeft size={20} />
              <span className="back-label">Atrás</span>
            </button>
          ) : (
            <div className="logo" aria-label="Paimon Design Assistant">
              <img src="./favicon.png" alt="" className="header-logo-img" aria-hidden="true" />
              <span>PAIMON</span>
            </div>
          )}
          <span className={`header-tool-name${headerName ? ' is-visible' : ''}`} aria-hidden={!headerName}>
            {headerName || pageName}
          </span>
        </div>

        <button
          className="theme-btn"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
      </header>

      {/* ─── MAIN ─── */}
      <main className="main-content">
        <ErrorBoundary
          resetKey={`${view}:${activeTool}`}
          title={activeTool ? `${TOOLS[activeTool].label} ha fallado` : undefined}
        >
          {ActiveTool ? (
            <Suspense fallback={<ToolFallback />}>
              <ActiveTool />
            </Suspense>
          ) : view === 'recent' ? (
            <RecentFiles />
          ) : view === 'settings' ? (
            <Settings theme={theme} onToggleTheme={toggleTheme} />
          ) : (
            <Dashboard
              onSelectTool={openTool}
              onPreloadTool={preloadTool}
              onViewRecent={() => navigate('recent')}
            />
          )}
        </ErrorBoundary>
      </main>

      {/* ─── NAVEGACIÓN ───
          Dentro de una herramienta se oculta: ahí manda la barra de acción de
          la propia herramienta, para no competir por la zona del pulgar. */}
      {!activeTool && (
        <>
          <div className="nav-scrim" aria-hidden="true" />
          <BottomNav view={view} onNavigate={navigate} onOpenTools={() => setToolsOpen(true)} />
        </>
      )}

      {/* ─── Selector rápido de herramienta (FAB) ─── */}
      <Sheet open={toolsOpen} title="Herramientas" onClose={() => setToolsOpen(false)}>
        <div className="tools-grid">
          {TOOL_CARDS.map((tool, i) => (
            <ToolCard key={tool.id} tool={tool} index={i} onSelect={openTool} onPreload={preloadTool} />
          ))}
        </div>
      </Sheet>
    </>
  );
}
