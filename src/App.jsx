import React, { useState, useEffect } from 'react';
import { Sun, Moon, ChevronLeft } from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import './index.css';

import Dashboard from './components/Dashboard';
import MagicEraser from './components/MagicEraser';
import Vectorizer from './components/Vectorizer';
import Upscaler from './components/Upscaler';
import FormatConverter from './components/FormatConverter';
import AnimatedLogo from './components/AnimatedLogo';

/* ─── TOOL LABELS ─── */
const TOOL_LABELS = {
  eraser:    'Magic Eraser',
  vectorizer:'Vectorizer',
  upscaler:  'AI Upscaler',
  converter: 'Converter',
};

/* ─── SPLASH ─── */
function SplashScreen({ onFinish }) {
  useEffect(() => {
    const t = setTimeout(onFinish, 3400);
    return () => clearTimeout(t);
  }, [onFinish]);

  return (
    <div className="splash-screen splash-exit" aria-hidden="true">
      <div className="splash-logo-container">
        <AnimatedLogo />
      </div>
      <span className="splash-name">Design Assistant</span>
    </div>
  );
}

/* ─── APP ─── */
export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [theme, setTheme]           = useState(() => localStorage.getItem('paimon_theme') || 'dark');
  const [activeTool, setActiveTool] = useState(null);

  /* Persist theme + sync StatusBar */
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('paimon_theme', theme);
    const color = theme === 'dark' ? '#06060a' : '#f5f5fa';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);

    // Update Android status bar color dynamically
    if (Capacitor.isNativePlatform()) {
      import('@capacitor/status-bar').then(({ StatusBar, Style }) => {
        StatusBar.setBackgroundColor({ color }).catch(() => {});
        StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
        StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
      }).catch(() => {});
    }
  }, [theme]);

  /* Native Back Button */
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const listener = CapacitorApp.addListener('backButton', () => {
      if (activeTool) setActiveTool(null);
      else CapacitorApp.exitApp();
    });
    return () => { listener.then(l => l.remove()); };
  }, [activeTool]);

  const toggleTheme = () => setTheme(p => p === 'dark' ? 'light' : 'dark');

  return (
    <>
      {showSplash && <SplashScreen onFinish={() => setShowSplash(false)} />}

      {/* Ambient background orbs */}
      <div className="neon-background" aria-hidden="true">
        <div className="orb orb-1" />
        <div className="orb orb-2" />
        <div className="orb orb-3" />
      </div>

      {/* ─── HEADER ─── */}
      <header className="app-header">
        <div className="header-left">
          {activeTool ? (
            <button
              className="back-btn"
              onClick={() => setActiveTool(null)}
              aria-label="Volver al menú"
            >
              <ChevronLeft size={20} />
              <span className="back-label">Menú</span>
            </button>
          ) : (
            <div className="logo" aria-label="Paimon Design Assistant">
              <img src="/favicon.png" alt="" className="header-logo-img" aria-hidden="true" />
              <span>PAIMON</span>
            </div>
          )}
          {activeTool && (
            <span className="header-tool-name">{TOOL_LABELS[activeTool]}</span>
          )}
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
        {!activeTool             && <Dashboard onSelectTool={setActiveTool} />}
        {activeTool === 'eraser'    && <MagicEraser />}
        {activeTool === 'vectorizer' && <Vectorizer />}
        {activeTool === 'upscaler'   && <Upscaler />}
        {activeTool === 'converter'  && <FormatConverter />}
      </main>
    </>
  );
}
