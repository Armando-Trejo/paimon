import { useState, useEffect, Suspense, useCallback, useRef } from 'react';
import { Sun, Moon, ChevronLeft, Loader2 } from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';
import './index.css';

import Dashboard from './components/Dashboard';
import ToolCard from './components/ToolCard';
import { TOOLS, getTool } from './toolCatalog';
import RecentFiles from './components/RecentFiles';
import Settings from './components/Settings';
import BottomNav from './components/BottomNav';
import Sheet from './components/Sheet';
import ErrorBoundary from './components/ErrorBoundary';
import ActionPicker from './components/ActionPicker';
import { useWorkspace } from './workspace/context';

/* Las herramientas se cargan bajo demanda (cada una es su propio chunk: con
   imports estáticos, abrir la app para convertir un PNG descargaba también
   jsPDF y el trazador WASM). El componente diferido y su precarga viven en
   `toolCatalog.js`, que es el único sitio donde se registra una herramienta. */

const VIEW_TITLES = { recent: 'Recientes', settings: 'Ajustes' };

/* Plugin nativo propio (IncomingSharePlugin.java): imágenes que llegan por
   «Compartir → Paimon» desde WhatsApp, Galería, Gmail… */
const IncomingShare = registerPlugin('IncomingShare');

function base64ToFile({ data, mimeType, name }) {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name || 'imagen.jpg', { type: mimeType || 'image/jpeg' });
}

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
    let raf = 0;
    let tries = 0;

    /* El titular no está en el DOM al cambiar de pantalla: las herramientas
       llegan por `Suspense` y pueden tardar varios frames en montar. Con un
       solo rAF el observador no se enganchaba a nada y el nombre de la
       pantalla ANTERIOR se quedaba en la barra (se veía «Converter» arriba
       con el titular «Converter» a la vista, justo lo que esto evita).
       Se reintenta durante ~20 frames y luego se abandona. */
    const attach = () => {
      const heading = document.querySelector('.main-content h2');
      if (!heading) {
        if (++tries < 20) raf = requestAnimationFrame(attach);
        return;
      }
      const io = new IntersectionObserver(
        ([entry]) => setScrolledOut(!entry.isIntersecting),
        // El titular se considera fuera cuando pasa por detrás del header.
        { rootMargin: `-${56 + 8}px 0px 0px 0px`, threshold: 0 }
      );
      io.observe(heading);
      cleanup = () => io.disconnect();
    };

    raf = requestAnimationFrame(attach);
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

/* ─── APP ─── */
export default function App() {
  const [theme, setTheme]           = useState(() => localStorage.getItem('paimon_theme') || 'dark');
  const [toolsOpen, setToolsOpen]   = useState(false);        // hoja del FAB

  /* Navegación y trabajo en curso viven en el workspace: abrir una herramienta
     desde el dashboard empieza de cero, pero saltar con «Continuar en» conserva
     la imagen y el rastro de pasos. Separarlo del estado local de App es lo que
     permite que una herramienta entregue su resultado a otra. */
  const { view, activeTool, openTool, openWithFile, navigate, goBack } = useWorkspace();

  /* Imagen que llegó antes que la herramienta: se pregunta qué hacer con ella. */
  const [incoming, setIncoming] = useState(null);
  const fabInputRef = useRef(null);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const pull = () => IncomingShare.getPending()
      .then(({ files }) => { if (files?.length) setIncoming(base64ToFile(files[0])); })
      .catch(() => {});
    pull();
    const sub = IncomingShare.addListener('received', pull);
    return () => { sub.then?.((l) => l.remove()); };
  }, []);

  const pickAction = useCallback((toolId) => {
    const file = incoming;
    setIncoming(null);
    if (file) openWithFile(toolId, file);
  }, [incoming, openWithFile]);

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
      if (incoming)                        setIncoming(null);
      else if (toolsOpen)                  setToolsOpen(false);
      else if (activeTool || view !== 'home') goBack();
      else                                 CapacitorApp.exitApp();
    });
    return () => { listener.then(l => l.remove()); };
  }, [activeTool, view, toolsOpen, incoming, goBack]);

  const toggleTheme = () => setTheme(p => (p === 'dark' ? 'light' : 'dark'));

  const preloadTool = useCallback((id) => { getTool(id)?.load().catch(() => {}); }, []);

  const startFresh = useCallback((id) => {
    setToolsOpen(false);
    openTool(id);
  }, [openTool]);

  const activeToolCfg = activeTool ? getTool(activeTool) : null;
  const ActiveTool = activeToolCfg?.Component || null;
  const showBack   = !!activeTool || view !== 'home';
  const pageName   = activeToolCfg ? activeToolCfg.label : VIEW_TITLES[view];

  /* El nombre aparece en la barra solo cuando el titular grande ya no se ve. */
  const titleScrolledOut = useTitleScrolledOut(`${view}:${activeTool}`);
  const headerName = titleScrolledOut ? pageName : null;

  return (
    <>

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
          title={activeToolCfg ? `${activeToolCfg.label} ha fallado` : undefined}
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
              onSelectTool={startFresh}
              onPreloadTool={preloadTool}
              onViewRecent={() => navigate('recent')}
              onImage={setIncoming}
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
          <BottomNav view={view} onNavigate={navigate} onOpenTools={() => fabInputRef.current?.click()} />
          <input ref={fabInputRef} type="file" accept="image/*" className="hidden-input"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setIncoming(f); }} />
        </>
      )}

      <ActionPicker file={incoming} onPick={pickAction} onClose={() => setIncoming(null)} />

      {/* ─── Selector rápido de herramienta (FAB) ─── */}
      <Sheet open={toolsOpen} title="Herramientas" onClose={() => setToolsOpen(false)}>
        <div className="tools-grid">
          {TOOLS.map((tool, i) => (
            <ToolCard key={tool.id} tool={tool} index={i} onSelect={startFresh} onPreload={preloadTool} />
          ))}
        </div>
      </Sheet>
    </>
  );
}
