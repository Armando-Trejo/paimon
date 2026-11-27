import { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Loader2, AlertTriangle, Layers, Square, Palette, Camera, SlidersHorizontal, Send, Crop, Eye, Moon, Wand2, Eraser, RotateCcw } from 'lucide-react';
import UploadArea from './UploadArea';
import Sheet from './Sheet';
import ResultBurst from './ResultBurst';
import { useHandoff } from '../workspace/useHandoff';
import { shareFiles, saveFiles } from '../utils/downloadHelper';
import { svgToPdfBlob } from '../engine/exportVector';
import { guessLogoRect } from '../engine/logoClean';
import CropOverlay from './CropOverlay';
import { notifySuccess, tapLight } from '../utils/haptics';
import { vectorizeImage, getSvgStats } from '../engine/vectorize';
import { analyzeImage } from '../engine/imageAnalysis';
import { isAbortError } from '../engine/abort';


/* Por encima de esto, re-trazar al mover un control se nota como un tirón, así
   que se pide a mano. Es ~2 frames de margen sobre los 153 ms que cuesta un
   logo grande. */
const LIVE_RETRACE_MS = 350;

const PRESETS = {
  logo: {
    label: 'Logo',
    Icon: Square,
    colorMode: 'color',
    colorDepth: 6,    // bits por canal: suficiente para colores de marca planos
    grouping: 16,     // agrupa fuerte: un logo son regiones planas, no degradados
    corners: 60,
    despeckle: 4,     // se come el ruido de compresion del PNG
  },
  illustration: {
    label: 'Ilustración',
    Icon: Palette,
    colorMode: 'color',
    colorDepth: 7,
    grouping: 10,
    corners: 60,
    despeckle: 3,
  },
  photo: {
    label: 'Fotografía',
    Icon: Camera,
    colorMode: 'color',
    // Vectorizar una foto siempre es estilizarla. Mas profundidad y menos
    // agrupacion la acercan al original a costa de paths.
    colorDepth: 8,
    grouping: 6,
    corners: 45,
    despeckle: 2,
  },
};

export default function Vectorizer() {
  const [file, setFile]                 = useState(null);
  const [previewUrl, setPreviewUrl]     = useState(null);
  const [svgContent, setSvgContent]     = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [error, setError]               = useState(null);
  const [svgStats, setSvgStats]         = useState(null);
  const [detected, setDetected]         = useState(null); // { type } auto-detección
  /* Modo logo: limpia la captura y la aplana a sus tintas antes de trazar
     (engine/logoClean.js). Se activa solo cuando lo detectado es un logo o
     una ilustración; en una foto no tiene sentido. */
  const [cleanMode, setCleanMode]       = useState(true);
  const [removeBg, setRemoveBg]         = useState(true);
  const [inks, setInks]                 = useState(null);
  const [cropOpen, setCropOpen]         = useState(false);
  const [cropFirst, setCropFirst]       = useState(false);
  const [cropGuess, setCropGuess]       = useState(null);    // dónde parece estar el logo   // recorte abierto antes del primer trazado
  const [showOriginal, setShowOriginal] = useState(false);
  const [darkStage, setDarkStage]       = useState(false);
  const [busyAction, setBusyAction]     = useState(null);   // 'share' | 'save'
  /* Al cargar una imagen se traza sola: el caso de uso es «me mandaron una
     captura, necesito el SVG», y un botón «Trazar» intermedio es un toque que
     no decide nada. */
  const [runToken, setRunToken]         = useState(0);

  // Controls
  const [colorMode, setColorMode]   = useState('color');
  const [monoColor, setMonoColor]   = useState('#000000');
  const [colorDepth, setColorDepth] = useState(6);
  const [grouping, setGrouping]     = useState(16);
  const [corners, setCorners]       = useState(60);
  const [despeckle, setDespeckle]   = useState(4);
  const [sheetOpen, setSheetOpen]   = useState(false);
  /* Los ajustes han cambiado desde el trazado que se está viendo. */
  const [stale, setStale]           = useState(false);
  /* Lo que costó el último trazado. Decide si re-trazar solo al mover un
     control o pedirlo a mano: con un logo son ~50 ms y puede ser en vivo, con
     una foto a muchos niveles se va a segundo y medio y no. */
  const [lastCostMs, setLastCostMs] = useState(0);
  /* Solo tras un trazado lanzado a mano: con el re-trazado en vivo saltaría en
     cada movimiento del slider y dejaría de significar nada. */
  const [burst, setBurst]           = useState(null);

  const abortRef     = useRef(null);   // cancela el trazado en curso

  const applyPreset = (key) => {
    const p = PRESETS[key];
    setColorMode(p.colorMode);
    setColorDepth(p.colorDepth);
    setGrouping(p.grouping);
    setCorners(p.corners);
    setDespeckle(p.despeckle);
  };

  /* Cualquier ajuste invalida el resultado que se está viendo. Se envuelven
     los setters en vez de vigilarlos con un efecto para que cargar una imagen
     nueva o aplicar un preset detectado no marquen como obsoleto algo que
     todavía no se ha trazado. */
  const tweak = (setter) => (value) => { setter(value); setStale(true); };

  // Revoca el object URL anterior: sin esto cada imagen cargada quedaba
  // retenida en memoria durante toda la sesión.
  const revokePreview = useCallback(() => {
    setPreviewUrl((prev) => {
      if (prev) { try { URL.revokeObjectURL(prev); } catch { /* noop */ } }
      return null;
    });
  }, []);

  useEffect(() => revokePreview, [revokePreview]);

  const handleFile = async (selectedFile) => {
    if (!selectedFile || !selectedFile.type.startsWith('image/')) {
      setError('Ese archivo no es una imagen. Prueba con JPG, PNG o WEBP.');
      return;
    }
    revokePreview();
    const url = URL.createObjectURL(selectedFile);
    setFile(selectedFile);
    setPreviewUrl(url);
    setSvgContent(null);
    setSvgStats(null);
    setError(null);
    setDetected(null);

    // Detección automática del tipo → aplica el mejor preset.
    try {
      const analysis = await analyzeImage(url);
      applyPreset(analysis.suggestedPreset);
      /* La detección va más allá del preset: si el logo tiene una sola tinta
         con peso, arranca en monocromo con ESA tinta; si tiene varias, ajusta
         los niveles de posterización a los que la imagen usa de verdad, en
         lugar de un número fijo. */
      setColorMode(analysis.suggestedColorMode);
      if (analysis.suggestedColorMode === 'monochrome') setMonoColor(analysis.dominantInk);
      setCleanMode(analysis.suggestedPreset !== 'photo');
      setRemoveBg(analysis.suggestedPreset !== 'photo');
      setDetected({
        type: analysis.suggestedPreset,
        mode: analysis.suggestedColorMode,
        inks: analysis.inkCount,
      });
      setStale(false);
    } catch {
      /* si falla, se quedan los valores por defecto */
    }
    /* Una captura de pantalla completa (chat, web) trae mucho más que el
       logo: se abre el recorte ANTES de trazar. Trazar todo y recortar
       después costaba dos toques más y un trazado tirado. Si se cierra sin
       recortar, se traza la imagen entera. */
    const dims = await new Promise((res) => {
      const im = new Image();
      im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight, im });
      im.onerror = () => res(null);
      im.src = url;
    });
    if (dims && dims.w >= 600 && dims.h / dims.w > 1.6) {
      let guess = null;
      try { guess = guessLogoRect(dims.im); } catch { /* sin pista */ }
      setCropGuess(guess);
      setCropFirst(true);
      setCropOpen(true);
    } else {
      setRunToken((t) => t + 1);
    }
  };

  /* `auto` distingue el re-trazado en vivo del que pide la persona. Antes se
     usaba `liveRetrace`, que dice si el automático está HABILITADO, no si
     este trazado concreto lo fue: con un logo (siempre por debajo del umbral)
     el momento de resultado no aparecía nunca. */
  const handleVectorize = async ({ auto = false } = {}) => {
    if (!previewUrl) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    setIsProcessing(true);
    setSvgStats(null);
    setError(null);
    setProgressText('Preparando imagen…');
    const startedAt = performance.now();

    try {
      const { svg, inks: foundInks } = await vectorizeImage(previewUrl, {
        colorMode,
        colorDepth,
        grouping,
        corners,
        despeckle,
        monoColor,
        cleanLogo: cleanMode,
        removeBackground: removeBg,
        signal,
        onProgress: (_pct, phase) => { if (!signal.aborted && phase) setProgressText(phase); },
      });

      if (signal.aborted) return;
      setSvgContent(svg);
      setInks(foundInks);
      setSvgStats(getSvgStats(svg));
      setIsProcessing(false);
      setStale(false);
      setLastCostMs(Math.round(performance.now() - startedAt));
      if (!auto) {
        const st = getSvgStats(svg);
        setBurst({ stat: st.curves.toLocaleString('es'), label: 'curvas Bézier' });
      }

    } catch (err) {
      // Cancelar no es un fallo: no se muestra banner de error.
      if (isAbortError(err) || signal.aborted) {
        setIsProcessing(false);
        setProgressText('');
        return;
      }
      console.error(err);
      setError('Error al vectorizar. Intenta con otra imagen o ajusta los parámetros.');
      setIsProcessing(false);
    }
  };

  /** Detiene el trazado en curso (termina el worker si hace falta). */
  const cancelProcessing = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsProcessing(false);
    setProgressText('');
  };

  /** Nombre base a partir del archivo del cliente («logo-cliente-vector»). */
  const baseName = () => {
    const raw = (file?.name || 'paimon').replace(/\.[^.]+$/, '');
    const clean = raw.replace(/[^\w\-áéíóúñÁÉÍÓÚÑ]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    return `${clean || 'paimon'}-vector`;
  };

  /** SVG + PDF vectorial, listos para enviar o guardar. */
  const buildFiles = async () => {
    const name = baseName();
    const svgBlob = new Blob([svgContent], { type: 'image/svg+xml' });
    const pdfBlob = await svgToPdfBlob(svgContent);
    return [{ blob: svgBlob, name: `${name}.svg` }, { blob: pdfBlob, name: `${name}.pdf` }];
  };

  const runAction = async (kind) => {
    if (!svgContent || busyAction) return;
    setBusyAction(kind);
    tapLight();
    try {
      const files = await buildFiles();
      const ok = kind === 'share' ? await shareFiles(files, 'Logo en vectores') : await saveFiles(files);
      if (ok) notifySuccess();
    } catch (err) {
      console.error(err);
      setError('No se pudieron preparar los archivos. Intenta de nuevo.');
    } finally {
      setBusyAction(null);
    }
  };

  /* Recorte: la imagen recortada sustituye a la de entrada y se vuelve a
     trazar sola. */
  const applyCrop = (url) => {
    setCropOpen(false);
    setCropFirst(false);
    setPreviewUrl((prev) => { if (prev) { try { URL.revokeObjectURL(prev); } catch { /* noop */ } } return url; });
    setSvgContent(null);
    setRunToken((t) => t + 1);
  };

  const resetState = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokePreview();
    setFile(null);
    setSvgContent(null); setSvgStats(null); setError(null); setDetected(null); setInks(null);
    setShowOriginal(false);
  };

  /* Re-trazado en vivo cuando sale barato.
     Medido: un logo son 52 ms a 400px y 153 ms a 1600px — se puede mover un
     control y ver el resultado cambiar. Una foto a 32 niveles se va a 1,4 s y
     2,4 MB de SVG, y ahí mover un slider bloquearía la interfaz en cada tick.
     El umbral lo decide lo que costó el trazado anterior, no una suposición
     sobre el dispositivo. */
  const liveRetrace = svgContent && lastCostMs > 0 && lastCostMs <= LIVE_RETRACE_MS;

  /* `handleVectorize` se redefine en cada render (cierra sobre todos los
     ajustes); se lee por ref para que el efecto de abajo no se reprograme en
     cada pulsación. El ref se declara ANTES de usarse: al revés, el análisis
     de hooks no puede reconocerlo como ref. */
  const retraceRef = useRef(null);
  useEffect(() => { retraceRef.current = handleVectorize; });

  useEffect(() => {
    if (!stale || !liveRetrace || isProcessing) return;
    const t = setTimeout(() => { retraceRef.current?.({ auto: true }); }, 250);
    return () => clearTimeout(t);
  }, [stale, liveRetrace, isProcessing]);

  useEffect(() => {
    if (runToken) retraceRef.current?.();
  }, [runToken]);

  /* Si otra herramienta mandó aquí su resultado, se carga solo. */
  useHandoff(handleFile);

  return (
    <div className="tool-workspace">
      <div className="tool-workspace-header">
        <h2>Vectorizar</h2>
        <p>Convierte logotipos e ilustraciones a SVG y PDF editables en Illustrator o Figma.</p>
      </div>

      {!file && <UploadArea onFile={handleFile} />}

      {error && (
        <div className="error-banner"><AlertTriangle size={18} />{error}</div>
      )}

      {file && (
        <div className="tool-stage">
          {/* EL RESULTADO PRIMERO. Antes venian siete grupos de controles —
              562px en un movil— y la vista previa empezaba en y=741, o sea
              fuera de pantalla: se subia una imagen y no se veia, se trazaba y
              tampoco. Los controles finos se han ido a una hoja inferior. */}
          <div className={`vector-stage${darkStage ? ' is-dark' : ''}`}>
            {svgContent && !showOriginal ? (
              <div className="svg-result" key={svgContent.length} dangerouslySetInnerHTML={{ __html: svgContent }} />
            ) : (
              <img src={previewUrl} alt="Original" />
            )}
            {isProcessing && <div className="scan-line" aria-hidden="true" />}
            <div className="vector-stage-tools">
              <button className="btn-tool" onClick={() => setCropOpen(true)} aria-label="Recortar" title="Recortar">
                <Crop size={17} />
              </button>
              {svgContent && (
                <button className={`btn-tool${showOriginal ? ' active' : ''}`}
                  onPointerDown={() => setShowOriginal(true)} onPointerUp={() => setShowOriginal(false)}
                  onPointerLeave={() => setShowOriginal(false)}
                  aria-label="Mantén para ver el original" title="Mantén para ver el original">
                  <Eye size={17} />
                </button>
              )}
              <button className="btn-tool" onClick={() => setSheetOpen(true)} aria-label="Ajustes de trazado" title="Ajustes de trazado">
                <SlidersHorizontal size={17} />
              </button>
              <button className={`btn-tool${darkStage ? ' active' : ''}`} onClick={() => setDarkStage((v) => !v)}
                aria-label="Fondo oscuro" title="Ver sobre fondo oscuro">
                <Moon size={17} />
              </button>
            </div>
          </div>
          {isProcessing && (
            <p className="stale-hint" aria-live="polite">{progressText || 'Calculando curvas…'}</p>
          )}

          {svgContent && !isProcessing && (
            <div className="ink-row">
              {inks?.length ? (
                <>
                  {inks.map((c) => <span key={c} className="ink-dot" style={{ background: c }} title={c} />)}
                  <span>{inks.length} {inks.length === 1 ? 'tinta' : 'tintas'} · {svgStats?.paths} figuras · {svgStats?.size}</span>
                </>
              ) : svgStats && (
                <span>{svgStats.paths} figuras · {svgStats.curves} curvas · {svgStats.size}</span>
              )}
            </div>
          )}

          {/* Lo que cambia el resultado de un logo, a la vista y de un toque. */}
          {detected?.type !== 'photo' && (
            <div className="toggle-chips" role="group" aria-label="Limpieza">
              <button className={`chip${cleanMode ? ' active' : ''}`} aria-pressed={cleanMode}
                onClick={() => { setCleanMode((v) => !v); setStale(true); }}>
                <Wand2 size={13} /> Limpieza de captura
              </button>
              <button className={`chip${removeBg ? ' active' : ''}`} aria-pressed={removeBg}
                onClick={() => { setRemoveBg((v) => !v); setStale(true); }}>
                <Eraser size={13} /> Eliminar fondo
              </button>
            </div>
          )}

          {stale && !isProcessing && (
            <p className="stale-hint" aria-live="polite">
              {liveRetrace
                ? 'Actualizando el trazado…'
                : 'Ajustes cambiados — vuelve a trazar para verlos.'}
            </p>
          )}
        </div>
      )}

      {/* Ajustes finos: fuera del camino hasta que hacen falta. */}
      <Sheet open={sheetOpen} title="Ajustes de trazado" onClose={() => setSheetOpen(false)}>
        <div className="control-group">
          <label>Tipo de imagen</label>
          <div className="chip-group" role="radiogroup" aria-label="Preset">
            {Object.entries(PRESETS).map(([key, p]) => (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={detected?.type === key}
                className={`chip${detected?.type === key ? ' active' : ''}`}
                onClick={() => {
                  applyPreset(key);
                  setDetected({ type: key });
                  setCleanMode(key !== 'photo');
                  setRemoveBg(key !== 'photo');
                  setStale(true);
                }}
              >
                <p.Icon size={13} /> {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="control-group">
          <label>Modo de color</label>
          <select value={colorMode} onChange={(e) => tweak(setColorMode)(e.target.value)} className="brutalist-input">
            <option value="color">Multicolor</option>
            <option value="monochrome">A una tinta (logos)</option>
          </select>
        </div>

        {colorMode === 'monochrome' ? (
          <div className="control-group">
            <label>Color de tinta</label>
            <input type="color" value={monoColor}
              onChange={(e) => tweak(setMonoColor)(e.target.value)} className="color-picker" />
          </div>
        ) : (
          <>
            <div className="control-group">
              <label>Riqueza de color <span>{colorDepth}</span></label>
              <input type="range" min="1" max="8" step="1" value={colorDepth}
                onChange={(e) => tweak(setColorDepth)(Number(e.target.value))} className="brutalist-slider" />
            </div>
            <div className="control-group">
              <label>Agrupar tonos parecidos <span>{grouping}</span></label>
              <input type="range" min="0" max="64" step="1" value={grouping}
                onChange={(e) => tweak(setGrouping)(Number(e.target.value))} className="brutalist-slider" />
            </div>
          </>
        )}

        <div className="control-group">
          <label>Esquinas vivas <span>{corners}°</span></label>
          <input type="range" min="0" max="180" step="5" value={corners}
            onChange={(e) => tweak(setCorners)(Number(e.target.value))} className="brutalist-slider" />
        </div>

        <div className="control-group">
          <label>Eliminar motas <span>{despeckle}</span></label>
          <input type="range" min="0" max="64" step="1" value={despeckle}
            onChange={(e) => tweak(setDespeckle)(Number(e.target.value))} className="brutalist-slider" />
        </div>

      </Sheet>

      {burst && (
        <ResultBurst
          accent="var(--c-vectorizer-flat)"
          title="Vectorizado"
          stat={burst.stat}
          statLabel={burst.label}
          onDone={() => setBurst(null)}
        />
      )}

      {cropOpen && previewUrl && (
        <CropOverlay
          src={previewUrl}
          hint={cropFirst ? 'Captura detectada. Ajusta el recuadro al logotipo.' : undefined}
          initialRect={cropFirst ? cropGuess : null}
          onApply={applyCrop}
          onClose={() => {
            setCropOpen(false);
            // Cerrar sin recortar en el primer paso = trazar la imagen entera.
            if (cropFirst) { setCropFirst(false); setRunToken((t) => t + 1); }
          }}
        />
      )}

      {/* Acción principal en la zona del pulgar: ENVIAR. El caso de uso
          termina en WhatsApp o en un correo, no en la galería. */}
      {file && (
        <div className="action-dock">
          {isProcessing ? (
            <button className="btn-primary" onClick={cancelProcessing}>
              <Loader2 className="spinner" size={17} /> Vectorizando… (cancelar)
            </button>
          ) : !svgContent || stale ? (
            <button className="btn-primary" onClick={() => handleVectorize()}>
              <Layers size={17} /> {svgContent ? 'Volver a trazar' : 'Trazar a SVG'}
            </button>
          ) : (
            <button className="btn-primary btn-accent-violet" onClick={() => runAction('share')} disabled={!!busyAction}>
              {busyAction === 'share' ? <Loader2 className="spinner" size={17} /> : <Send size={17} />} Enviar SVG + PDF
            </button>
          )}
          {svgContent && !isProcessing && (
            <button className="btn-secondary btn-icon" onClick={() => runAction('save')} disabled={!!busyAction}
              aria-label="Guardar SVG y PDF" title="Guardar SVG y PDF">
              {busyAction === 'save' ? <Loader2 className="spinner" size={16} /> : <Download size={16} />}
            </button>
          )}
          {!isProcessing && (
            <button className="btn-secondary btn-icon" onClick={resetState} aria-label="Empezar con otra imagen" title="Otra imagen">
              <RotateCcw size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
