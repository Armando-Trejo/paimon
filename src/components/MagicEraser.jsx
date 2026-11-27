import { useState, useRef, useEffect, useCallback } from 'react';
import { Download, Eraser, Brush, Undo2, Redo2, Loader2, AlertTriangle, Zap, Columns2, HardDriveDownload, SlidersHorizontal, Crosshair, Maximize2, Plus, Minus } from 'lucide-react';
import { downloadAndSaveFile, compressImageIfNeeded } from '../utils/downloadHelper';
import { removeBackground, BG_MODELS, getModelBadgeLabels, getAvailableModels, getHiddenModelReason, getModelSizeMB, warmupModel, disposeModels } from '../engine/backgroundRemoval';
import { getModelsCacheStatus, isMeteredConnection, CONFIRM_DOWNLOAD_MB } from '../engine/modelCache';
import { isAbortError } from '../engine/abort';
import { createClickSegmenter, disposeSam } from '../engine/clickSegment';
import { guideFromRgba, guidedFilter, estimateBackgroundMap, decontaminateStrip } from '../engine/matting';
import { useCanvasGestures } from '../utils/useCanvasGestures';
import { tapLight, tapMedium, notifySuccess, notifyError } from '../utils/haptics';
import OfflineModels from './OfflineModels';
import UploadArea from './UploadArea';
import ChipGroup from './ChipGroup';
import Sheet from './Sheet';
import ResultBurst from './ResultBurst';
import ChainNext from './ChainNext';
import { useHandoff } from '../workspace/useHandoff';


// ─── Modelos (BiRefNet MIT · MODNet Apache-2.0 → uso comercial permitido) ──────


// ─── Límites del editor ───────────────────────────────────────────────────────
// El retoque se hace sobre una máscara acotada, NO sobre la imagen a resolución
// completa. Al exportar, la máscara se escala y se aplica sobre el original, así
// que el resultado conserva toda la resolución sin que el editor cargue con ella.
//
// 1280 px de lado × 10 pasos de historial ≈ 16 MB máximos en memoria. La versión
// anterior guardaba un PNG en base64 de la imagen completa por cada pincelada
// (~10 MB cada uno, sin límite) y agotaba la RAM del WebView en pocos trazos.
const EDIT_MAX_SIDE = 1280;
const MAX_HISTORY   = 10;

// ─── Progress phase (fallback si el servicio no envía texto) ───────────────────
function getProgressPhase(pct) {
  if (pct < 10) return 'Iniciando modelo IA…';
  if (pct < 60) return 'Preparando el modelo…';
  if (pct < 75) return 'Analizando imagen…';
  if (pct < 88) return 'Detectando sujeto…';
  if (pct < 95) return 'Refinando bordes…';
  return 'Finalizando…';
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function MagicEraser() {
  const [file, setFile]                       = useState(null);
  const [previewUrl, setPreviewUrl]           = useState(null);
  const [cutoutUrl, setCutoutUrl]             = useState(null);
  const [isProcessing, setIsProcessing]       = useState(false);
  const [isEditing, setIsEditing]             = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressPhaseText, setProgressPhaseText] = useState('');
  const [error, setError]                     = useState(null);
  const [modelId, setModelId]                 = useState('max');   // calidad primero (ver BG_MODELS.max)
  const [featherEdges, setFeatherEdges]       = useState(true);
  const [bgFill, setBgFill]                   = useState('transparent'); // 'transparent' | hex
  const [showComparison, setShowComparison]   = useState(false);
  const [sheetOpen, setSheetOpen]             = useState(false);
  const [badgeLabels, setBadgeLabels]         = useState({});
  /* Solo los modelos que ESTE dispositivo puede ejecutar. Ofrecer los demás
     era invitar a un fallo seguro: sin GPU, BiRefNet y BEN2 revientan con
     `std::bad_alloc` y dejan el heap de WASM inservible para el resto de la
     sesión. */
  const [models, setModels]                   = useState([]);
  const [hiddenReason, setHiddenReason]       = useState(null);
  const [burst, setBurst]                     = useState(null);
  /* Qué modelos ya están guardados en el teléfono y cuánto pesa el elegido.
     Con eso se avisa del tamaño ANTES de la primera descarga y, con datos
     móviles, se pide confirmación: bajar 42 MB sin preguntar fue una queja
     esperable. */
  const [cachedMap, setCachedMap]             = useState({});
  const [modelSizeMB, setModelSizeMB]         = useState(null);
  const [confirmDownload, setConfirmDownload] = useState(false);

  const [brushMode, setBrushMode] = useState('erase');
  /* Selección por toque (SlimSAM). `samPoints` acumula los toques para poder
     refinar: SAM mejora la máscara con cada punto adicional en lugar de
     empezar de cero, que es lo que hace útil un segundo toque. */
  const [samState, setSamState] = useState('idle');   // idle | loading | ready | error
  const [samProgress, setSamProgress] = useState(0);
  const samRef    = useRef(null);
  const samPoints = useRef([]);
  /* El recuento va aparte en estado: los puntos viven en un ref para que el
     manejador asíncrono no lea una lista obsoleta, pero un ref leído durante
     el render no repinta, y el mensaje de ayuda tiene que cambiar tras el
     primer toque. */
  const [samPointCount, setSamPointCount] = useState(0);
  /* Dirección de la selección: recuperar lo que el recorte se comió o quitar
     lo que dejó de más. Las dos cosas pasan, y una sola no sirve. */
  const [samOp, setSamOp] = useState('add');   // add | subtract
  /* Máscara de ANTES de empezar esta selección. Es lo que permite que el
     segundo toque refine la misma región en lugar de apilar otra encima. */
  const samBaseRef = useRef(null);
  const [brushSize, setBrushSize] = useState(30);
  const [history, setHistory]     = useState([]);   // Uint8ClampedArray[] (solo alfa)
  const [historyStep, setHistoryStep] = useState(-1);
  const [brushPos, setBrushPos]   = useState({ x: 0, y: 0, visible: false });
  const [comparePos, setComparePos] = useState(50);
  const isDraggingCompare = useRef(false);

  const canvasRef         = useRef(null);   // lienzo visible (composición)
  const baseRef           = useRef(null);   // offscreen: original a resolución de edición
  const maskRef           = useRef(null);   // offscreen: máscara (valor en canal alfa)
  const editDims          = useRef({ w: 0, h: 0 });
  const origFullRef       = useRef(null);   // Image original a resolución completa
  const objectUrls        = useRef([]);     // para revocar y no filtrar memoria
  const isDrawing         = useRef(false);
  const lastPos           = useRef({ x: 0, y: 0 });
  const compareWrapRef    = useRef(null);
  const abortRef          = useRef(null);   // cancela el procesado en curso

  // ── Gestión de object URLs (evita fugas de memoria) ─────────────────────────
  const trackUrl = (url) => { objectUrls.current.push(url); return url; };
  const revokeAllUrls = useCallback(() => {
    objectUrls.current.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* noop */ } });
    objectUrls.current = [];
  }, []);

  useEffect(() => revokeAllUrls, [revokeAllUrls]);

  /* Al salir de la herramienta se liberan los modelos. «Máxima» deja ~300 MB
     en memoria y, al pasar con «Continuar en» al Upscaler, Android mataba la
     app (señal 9, 336 MB de RSS) en cuanto TensorFlow.js cargaba lo suyo.
     Volver a entrar los recarga desde la caché (sin descargar nada). */
  useEffect(() => () => {
    disposeModels().catch(() => {});
    disposeSam().catch(() => {});
  }, []);

  // ── Pesos reales de descarga para este dispositivo ──────────────────────────
  useEffect(() => {
    getModelBadgeLabels().then(setBadgeLabels).catch(() => {});
    getAvailableModels().then((list) => {
      setModels(list);
      // Si el modelo preseleccionado no está disponible aquí, se mueve al
      // primero que sí lo esté en vez de dejar elegido uno que va a fallar.
      setModelId((cur) => (list.some((m) => m.id === cur) ? cur : list[0]?.id || cur));
    }).catch(() => {});
    getHiddenModelReason().then(setHiddenReason).catch(() => {});
    getAvailableModels()
      .then((list) => getModelsCacheStatus(list))
      .then(setCachedMap)
      .catch(() => {});
  }, []);

  useEffect(() => {
    let alive = true;
    getModelSizeMB(modelId).then((mb) => { if (alive) setModelSizeMB(mb); }).catch(() => {});
    return () => { alive = false; };
  }, [modelId]);

  const needsDownload = cachedMap[modelId] === false;

  /* Precarga: si el modelo ya está en el teléfono, se carga mientras el
     usuario elige la foto. Cargar «Máxima» (dos modelos) son ~20 s en un
     teléfono sin GPU, y antes se pagaban DESPUÉS de tocar el botón. Corre en
     el Worker de ONNX, así que no traba la pantalla. Solo con el modelo ya
     guardado: precargar no debe gastar datos. */
  useEffect(() => {
    if (cachedMap[modelId] !== true) return;
    // «Máxima» usa además el ISNet de «General»: los dos tienen que estar.
    if (BG_MODELS[modelId]?.guide && cachedMap.general !== true) return;
    warmupModel(modelId).catch(() => {});
  }, [modelId, cachedMap]);

  // ── File handler ────────────────────────────────────────────────────────────
  const handleFile = async (selected) => {
    if (!selected?.type.startsWith('image/')) {
      setError('Ese archivo no es una imagen. Prueba con JPG, PNG o WEBP.');
      return;
    }
    revokeAllUrls();
    const url = trackUrl(URL.createObjectURL(selected));
    setFile(selected);
    setPreviewUrl(url);
    setCutoutUrl(null);
    setIsEditing(false);
    setShowComparison(false);
    setError(null);
    setHistory([]);
    setHistoryStep(-1);

    try {
      // Se espera la carga: antes se asignaba la Image sin esperar y el pincel
      // podía dibujar sobre una imagen todavía vacía.
      origFullRef.current = await loadImage(url);
    } catch {
      setError('No se pudo abrir la imagen.');
    }
  };

  // ── Process image with selected model (engine service) ──────────────────────
  const handleRemoveBackground = async ({ confirmed = false } = {}) => {
    if (!file) return;
    if (!confirmed && needsDownload && (modelSizeMB || 0) >= CONFIRM_DOWNLOAD_MB && isMeteredConnection()) {
      setConfirmDownload(true);
      return;
    }
    setConfirmDownload(false);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    setIsProcessing(true);
    setError(null);
    setProgressPercent(0);
    setProgressPhaseText('');

    try {
      /* Reescalado previo SIEMPRE, no solo para archivos grandes.
         Los modelos de recorte trabajan a 1024² internamente: darles más
         píxeles no mejora la máscara ni un poco, y sí infla los búferes
         intermedios — que en CPU viven en el mismo heap de WASM que los pesos.
         Una foto de 12 MP entraba entera y acababa en `std::bad_alloc`.
         La máscara se aplica después sobre el original a resolución completa,
         así que la calidad de la exportación no depende de esto. */
      setProgressPercent(3);
      const sourceUrl = await compressImageIfNeeded(previewUrl, 1024, 0.9);

      const resultBlob = await removeBackground(sourceUrl, {
        modelId,
        feather: featherEdges,
        signal,
        onProgress: (pct, phase) => {
          if (signal.aborted) return;
          setProgressPercent(pct);
          if (phase) setProgressPhaseText(phase);
        },
      });

      if (signal.aborted) return;
      const url = trackUrl(URL.createObjectURL(resultBlob));
      const cutoutImg = await loadImage(url);

      setCutoutUrl(url);
      setCachedMap((m) => ({ ...m, [modelId]: true }));
      initEditor(cutoutImg);

      setIsProcessing(false);
      setIsEditing(true);
      setProgressPercent(100);
      // El recorte tarda y la gente deja de mirar la pantalla: avisar sin
      // pantalla es justo para lo que sirve un háptico.
      notifySuccess();
      setBurst({ w: cutoutImg.width, h: cutoutImg.height });

    } catch (err) {
      // Cancelar no es un fallo: no se muestra banner de error.
      if (isAbortError(err) || signal.aborted) {
        setIsProcessing(false);
        setProgressPercent(0);
        return;
      }
      console.error('BG removal error:', err);
      notifyError();
      setError(`Error: ${err.message || 'Verifica tu conexión e intenta de nuevo.'}`);
      setIsProcessing(false);
      setProgressPercent(0);
    }
  };

  /** Detiene el procesado en curso (el botón antes solo reseteaba la UI). */
  const cancelProcessing = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsProcessing(false);
    setProgressPercent(0);
    setProgressPhaseText('');
  };

  // ── Editor: capas base + máscara ────────────────────────────────────────────
  /**
   * Monta el editor a partir del recorte que devuelve la IA.
   *
   * `base`  = imagen ORIGINAL opaca (el pincel «restaurar» necesita los píxeles
   *           que la IA borró, así que no puede partir del recorte).
   * `mask`  = canal alfa del recorte, en el alfa de un canvas aparte.
   * visible = base recortada por mask vía `destination-in`.
   */
  const initEditor = (cutoutImg) => {
    const orig = origFullRef.current;
    if (!orig) return;

    const longest = Math.max(cutoutImg.width, cutoutImg.height);
    const scale = longest > EDIT_MAX_SIDE ? EDIT_MAX_SIDE / longest : 1;
    const w = Math.max(1, Math.round(cutoutImg.width * scale));
    const h = Math.max(1, Math.round(cutoutImg.height * scale));

    // Capa base: el original, opaco, a resolución de edición.
    const base = document.createElement('canvas');
    base.width = w; base.height = h;
    base.getContext('2d').drawImage(orig, 0, 0, w, h);
    baseRef.current = base;

    // Capa máscara: el alfa del recorte de la IA.
    const mask = document.createElement('canvas');
    mask.width = w; mask.height = h;
    const mctx = mask.getContext('2d', { willReadFrequently: true });
    mctx.drawImage(cutoutImg, 0, 0, w, h);
    // Blanquea el RGB dejando el alfa intacto: así la máscara es utilizable
    // tanto por `destination-in` como visualmente si hiciera falta depurarla.
    mctx.globalCompositeOperation = 'source-in';
    mctx.fillStyle = '#fff';
    mctx.fillRect(0, 0, w, h);
    mctx.globalCompositeOperation = 'source-over';
    maskRef.current = mask;
    editDims.current = { w, h };

    const snap = snapshotMask();
    setHistory(snap ? [snap] : []);
    setHistoryStep(0);
  };

  /** Recompone el lienzo visible: base recortada por la máscara. */
  const renderDisplay = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    const mask = maskRef.current;
    if (!canvas || !base || !mask) return;
    const ctx = canvas.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }, []);

  // El lienzo visible solo existe una vez montado el editor, así que sus
  // dimensiones y el primer pintado se aplican aquí y no en `initEditor`.
  useEffect(() => {
    if (!isEditing || showComparison) return;
    const canvas = canvasRef.current;
    const { w, h } = editDims.current;
    if (!canvas || !w || !h) return;
    canvas.width = w;
    canvas.height = h;
    renderDisplay();
  }, [isEditing, showComparison, renderDisplay]);

  /** Copia solo el canal alfa de la máscara: 1 byte por píxel. */
  const snapshotMask = () => {
    const mask = maskRef.current;
    if (!mask) return null;
    const { width: w, height: h } = mask;
    const data = mask.getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, w, h).data;
    const alpha = new Uint8ClampedArray(w * h);
    for (let p = 0; p < w * h; p++) alpha[p] = data[p * 4 + 3];
    return alpha;
  };

  /** Reconstruye la máscara desde un snapshot de alfa. */
  const restoreMask = (alpha) => {
    const mask = maskRef.current;
    if (!mask || !alpha) return;
    const { width: w, height: h } = mask;
    const ctx = mask.getContext('2d', { willReadFrequently: true });
    const img = ctx.createImageData(w, h);
    for (let p = 0; p < w * h; p++) {
      const i = p * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = alpha[p];
    }
    ctx.putImageData(img, 0, 0);
    renderDisplay();
  };

  // ── Selección por toque (SlimSAM) ──────────────────────────────────────────
  /**
   * Prepara el segmentador sobre la capa base, que ya está a resolución de
   * edición: así los puntos del lienzo y la máscara que devuelve SAM comparten
   * sistema de coordenadas y no hay que reescalar nada por toque.
   */
  const ensureSegmenter = useCallback(async () => {
    if (samRef.current) return samRef.current;
    const base = baseRef.current;
    if (!base) return null;

    setSamState('loading');
    setSamProgress(0);
    try {
      const seg = await createClickSegmenter(base.toDataURL('image/png'), {
        onProgress: (pct) => setSamProgress(pct),
      });
      samRef.current = seg;
      setSamState('ready');
      return seg;
    } catch (e) {
      console.error('[eraser] SlimSAM no disponible:', e);
      setSamState('error');
      return null;
    }
  }, []);

  /**
   * Afina el borde de una región de SAM contra los píxeles reales.
   *
   * El decoder resuelve a 256²: ampliado al lienzo, su contorno cae CERCA del
   * borde real pero no encima. El filtro guiado lo recoloca sobre el borde que
   * de verdad hay en la imagen — el mismo tratamiento que ya recibe la máscara
   * del recorte automático, así que una región recuperada a mano no se
   * distingue del resto por tener el borde peor.
   */
  const refineRegion = (region, w, h) => {
    const base = baseRef.current;
    if (!base) return region;
    const rgba = base.getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, w, h).data;
    const n = w * h;
    const soft = new Float32Array(n);
    for (let i = 0; i < n; i++) soft[i] = region[i] / 255;
    const refined = guidedFilter(guideFromRgba(rgba, n), soft, w, h, 3, 1e-4);
    const out = new Uint8ClampedArray(n);
    for (let i = 0; i < n; i++) out[i] = refined[i] * 255;
    return out;
  };

  /**
   * Suma o resta la región señalada a la máscara que YA había.
   *
   * Aquí estaba el fallo que dejaba esta herramienta sin servir: la región de
   * SAM SUSTITUÍA la máscara entera. Si el recorte automático acertaba en el
   * 95% de la figura y se dejaba un brazo, tocar el brazo tiraba ese 95% y
   * dejaba solo lo que SAM reconociera del brazo — lo contrario de corregir.
   *
   * Se compone contra la máscara de antes de esta selección, no contra la
   * actual: los toques siguientes refinan la MISMA región con más puntos, y si
   * la versión refinada encoge, acumular sobre el resultado anterior dejaría
   * pegado el sobrante del toque previo.
   */
  const composeSamRegion = (region, op) => {
    const mask = maskRef.current;
    const prev = samBaseRef.current;
    if (!mask || !prev || !region) return;
    const { width: w, height: h } = mask;
    if (region.length !== w * h || prev.length !== w * h) return;

    const add = featherEdges ? refineRegion(region, w, h) : region;
    const out = new Uint8ClampedArray(w * h);
    /* Unión e intersección difusas. `max`/`min` respetan el alfa blando de
       ambos lados; sumar oscurecería el solape y dejaría una costura justo
       donde las dos máscaras coinciden. */
    if (op === 'subtract') {
      for (let p = 0; p < out.length; p++) out[p] = Math.min(prev[p], 255 - add[p]);
    } else {
      for (let p = 0; p < out.length; p++) out[p] = Math.max(prev[p], add[p]);
    }
    restoreMask(out);
  };

  /** Un toque en modo selección: añade el punto y vuelve a resolver. */
  const handleSelectTap = async (e) => {
    const seg = await ensureSegmenter();
    if (!seg) return;
    const { x, y } = getCanvasPos(e);
    // Primer toque de la selección: se congela el punto de partida.
    if (!samPoints.current.length) samBaseRef.current = snapshotMask();
    samPoints.current = [...samPoints.current, { x, y, positive: true }];
    setSamPointCount(samPoints.current.length);
    try {
      const region = await seg.segment(samPoints.current);
      composeSamRegion(region, samOp);
      pushHistory();
      tapLight();
    } catch (err) {
      console.error('[eraser] fallo al segmentar:', err);
      setSamState('error');
    }
  };

  /* Cambiar de herramienta descarta la selección: al volver al modo selección
     se empieza una nueva en lugar de refinar una que ya no está a la vista.
     Es un evento, no un efecto derivado del estado. */
  const changeMode = useCallback((mode) => {
    samPoints.current = [];
    samBaseRef.current = null;
    setSamPointCount(0);
    setBrushMode(mode);
    tapLight();
  }, []);

  /* Cambiar de dirección también empieza una selección nueva: los puntos
     acumulados describen una región que se estaba SUMANDO, y reutilizarlos
     para restar borraría lo que se acababa de recuperar. */
  const changeSamOp = useCallback((op) => {
    samPoints.current = [];
    samBaseRef.current = null;
    setSamPointCount(0);
    setSamOp(op);
    tapLight();
  }, []);

  /* El segmentador retiene los embeddings de la imagen (varios MB), así que se
     libera al salir del editor o al cambiar de imagen. */
  useEffect(() => () => {
    samRef.current?.dispose?.();
    samRef.current = null;
  }, []);

  const pushHistory = () => {
    const snap = snapshotMask();
    if (!snap) return;
    const next = [...history.slice(0, historyStep + 1), snap].slice(-MAX_HISTORY);
    setHistory(next);
    setHistoryStep(next.length - 1);
  };

  const handleUndo = useCallback(() => {
    if (historyStep > 0) {
      const s = historyStep - 1;
      restoreMask(history[s]);
      setHistoryStep(s);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyStep, history]);

  const handleRedo = useCallback(() => {
    if (historyStep < history.length - 1) {
      const s = historyStep + 1;
      restoreMask(history[s]);
      setHistoryStep(s);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyStep, history]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (!isEditing) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); handleUndo(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); handleRedo(); }
      if (e.key === 'e' || e.key === 'E') changeMode('erase');
      if (e.key === 'r' || e.key === 'R') changeMode('restore');
      if (e.key === 's' || e.key === 'S') changeMode('select');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isEditing, handleUndo, handleRedo, changeMode]);

  // ── Drawing ────────────────────────────────────────────────────────────────
  const getCanvasPos = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect   = canvas.getBoundingClientRect();
    const scaleX = canvas.width  / rect.width;
    const scaleY = canvas.height / rect.height;
    const cx = e.touches?.[0]?.clientX ?? e.clientX;
    const cy = e.touches?.[0]?.clientY ?? e.clientY;
    return { x: (cx - rect.left) * scaleX, y: (cy - rect.top) * scaleY };
  };

  const startDrawing = (e) => {
    e.preventDefault();
    // Dos dedos son un gesto de encuadre, no un trazo: si no se corta aquí,
    // pellizcar deja un borrón pintado por el camino.
    if (isGesturing()) { isDrawing.current = false; return; }
    // En modo selección el lienzo no se pinta: el toque es una orden para el
    // modelo, no un trazo.
    if (brushMode === 'select') { handleSelectTap(e); return; }
    isDrawing.current = true;
    lastPos.current = getCanvasPos(e);
  };

  /**
   * Ambos pinceles son ahora un simple trazo sobre la máscara. El «restaurar»
   * anterior redibujaba la imagen original completa cada 4 px de recorrido —
   * cien `drawImage` a resolución completa dentro de un solo `mousemove`.
   */
  const draw = (e) => {
    e.preventDefault();
    const cx = e.touches?.[0]?.clientX ?? e.clientX;
    const cy = e.touches?.[0]?.clientY ?? e.clientY;
    setBrushPos({ x: cx, y: cy, visible: true });

    if (brushMode === 'select') return;
    if (isGesturing()) { isDrawing.current = false; return; }
    if (!isDrawing.current || !maskRef.current) return;
    const curPos = getCanvasPos(e);
    const ctx = maskRef.current.getContext('2d', { willReadFrequently: true });
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;
    ctx.strokeStyle = '#fff';
    ctx.globalCompositeOperation = brushMode === 'erase' ? 'destination-out' : 'source-over';
    ctx.beginPath();
    ctx.moveTo(lastPos.current.x, lastPos.current.y);
    ctx.lineTo(curPos.x, curPos.y);
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';

    lastPos.current = curPos;
    renderDisplay();
  };

  const stopDrawing = () => {
    if (isDrawing.current) pushHistory();
    isDrawing.current = false;
  };

  // ── Comparison slider ──────────────────────────────────────────────────────
  const onCompareDrag = useCallback((e) => {
    if (!compareWrapRef.current) return;
    const rect = compareWrapRef.current.getBoundingClientRect();
    const cx   = e.touches?.[0]?.clientX ?? e.clientX;
    const pct  = Math.max(0, Math.min(100, ((cx - rect.left) / rect.width) * 100));
    setComparePos(pct);
  }, []);

  // Los listeners se montan SOLO mientras se arrastra: antes vivían en `window`
  // durante toda la sesión y corrían en cada movimiento del ratón.
  const [isCompareDragging, setIsCompareDragging] = useState(false);
  useEffect(() => {
    if (!isCompareDragging) return;
    const up = () => { isDraggingCompare.current = false; setIsCompareDragging(false); };
    window.addEventListener('mouseup', up);
    window.addEventListener('touchend', up);
    window.addEventListener('mousemove', onCompareDrag);
    window.addEventListener('touchmove', onCompareDrag, { passive: false });
    return () => {
      window.removeEventListener('mouseup', up);
      window.removeEventListener('touchend', up);
      window.removeEventListener('mousemove', onCompareDrag);
      window.removeEventListener('touchmove', onCompareDrag);
    };
  }, [isCompareDragging, onCompareDrag]);

  const beginCompareDrag = () => { isDraggingCompare.current = true; setIsCompareDragging(true); };

  // El ancho del contenedor se mide con ResizeObserver. Leerlo desde el ref
  // durante el render devolvía `undefined` en el primer pintado (y se quedaba
  // en el fallback de 300 px), así que la imagen «antes» salía encogida.
  const [compareWidth, setCompareWidth] = useState(0);
  useEffect(() => {
    const el = compareWrapRef.current;
    if (!el || !showComparison) return;
    const ro = new ResizeObserver(([entry]) => setCompareWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showComparison]);

  const resetState = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokeAllUrls();
    setFile(null); setPreviewUrl(null); setCutoutUrl(null);
    setIsEditing(false); setShowComparison(false);
    setError(null); setHistory([]); setHistoryStep(-1);
    setBrushPos({ x: 0, y: 0, visible: false });
    baseRef.current = null;
    maskRef.current = null;
    origFullRef.current = null;
    // Los embeddings de SlimSAM son de ESTA imagen: con otra no valen, y son
    // varios MB. El modelo en si se queda en cache para no re-descargarlo.
    samRef.current?.dispose?.();
    samRef.current = null;
    samPoints.current = [];
    samBaseRef.current = null;
    setSamPointCount(0);
    setSamState('idle');
  };

  // ── Export ─────────────────────────────────────────────────────────────────
  /**
   * Compone el resultado a la RESOLUCIÓN COMPLETA del original: la máscara de
   * edición se escala al vuelo y se aplica sobre la imagen sin comprimir.
   * (Antes se exportaba a la resolución del lienzo, ya reducida.)
   */
  /**
   * Quita del borde el color del fondo original, a resolución completa.
   *
   * Sin esto, el píxel semitransparente del borde conserva la mezcla con el
   * fondo viejo: un recorte hecho sobre pared blanca y pegado sobre negro
   * deja una orla clara (y al revés). El refinado ya lo corregía, pero solo en
   * la vista previa: la exportación recompone desde el original y lo perdía.
   *
   * El color de fondo se estima a resolución de edición (barato) y se aplica
   * al original por franjas de 256 filas, para no duplicar en memoria una
   * foto de 12 MP.
   */
  const decontaminateFullRes = (cctx, W, H) => {
    const base = baseRef.current;
    const mask = maskRef.current;
    if (!base || !mask) return;
    try {
      const ew = mask.width, eh = mask.height;
      const baseData = base.getContext('2d').getImageData(0, 0, ew, eh).data;
      const maskData = mask.getContext('2d').getImageData(0, 0, ew, eh).data;
      const a = new Uint8ClampedArray(ew * eh);
      for (let i = 0; i < a.length; i++) a[i] = maskData[i * 4 + 3];
      const radius = 3;
      const map = estimateBackgroundMap(baseData, a, ew, eh, radius);

      const STRIP = 256;
      const strip = document.createElement('canvas');
      strip.width = W; strip.height = STRIP;
      const sctx = strip.getContext('2d', { willReadFrequently: true });
      for (let y0 = 0; y0 < H; y0 += STRIP) {
        const rows = Math.min(STRIP, H - y0);
        sctx.clearRect(0, 0, W, STRIP);
        sctx.drawImage(mask, 0, 0, ew, eh, 0, -y0, W, H);
        const mStrip = sctx.getImageData(0, 0, W, rows).data;
        const img = cctx.getImageData(0, y0, W, rows);
        if (decontaminateStrip(img.data, mStrip, W, y0, rows, H, map, ew, eh)) {
          cctx.putImageData(img, 0, y0);
        }
      }
    } catch (err) {
      /* Si falta memoria se exporta sin descontaminar: peor borde, pero el
         usuario no pierde el recorte. */
      console.warn('[eraser] descontaminación omitida:', err?.message);
    }
  };

  const renderComposited = () => {
    const orig = origFullRef.current;
    const mask = maskRef.current;
    if (!orig || !mask) return null;

    const W = orig.naturalWidth  || orig.width;
    const H = orig.naturalHeight || orig.height;

    const cut = document.createElement('canvas');
    cut.width = W; cut.height = H;
    const cctx = cut.getContext('2d', { willReadFrequently: true });
    cctx.drawImage(orig, 0, 0, W, H);
    decontaminateFullRes(cctx, W, H);
    cctx.globalCompositeOperation = 'destination-in';
    cctx.drawImage(mask, 0, 0, W, H);
    cctx.globalCompositeOperation = 'source-over';

    if (bgFill === 'transparent') return cut.toDataURL('image/png');

    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const octx = out.getContext('2d');
    octx.fillStyle = bgFill;
    octx.fillRect(0, 0, W, H);
    octx.drawImage(cut, 0, 0);
    return out.toDataURL('image/png');
  };

  const handleDownload = () => {
    const dataUrl = renderComposited();
    if (!dataUrl) return;
    const name = bgFill === 'transparent' ? 'paimon-cutout.png' : 'paimon-fondo.png';
    downloadAndSaveFile(dataUrl, name, 'image/png');
  };

  /* Pellizco y desplazamiento sobre el lienzo. El transform va al propio
     <canvas>, así que `getCanvasPos` sigue devolviendo coordenadas correctas
     con cualquier zoom sin cambiar nada del pincel. */
  const { elRef: canvasGestureRef, scale: canvasScale, reset: resetZoom, isGesturing } =
    useCanvasGestures({ enabled: isEditing && !showComparison });

  /* El lienzo lo necesitan dos sitios: el componente (para pintar) y el hook
     de gestos (para el transform). Un callback inline se recrearia en cada
     render y React lo invocaria con null y luego con el nodo cada vez. */
  const attachCanvas = useCallback((node) => {
    canvasRef.current = node;
    canvasGestureRef.current = node;
  }, [canvasGestureRef]);

  /* Si otra herramienta mandó aquí su resultado, se carga solo. */
  useHandoff(handleFile);

  const progressPhase = progressPhaseText || getProgressPhase(progressPercent);
  const selectedModel = BG_MODELS[modelId];

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="tool-workspace">
      {/* Brush cursor indicator */}
      {isEditing && brushPos.visible && brushMode !== 'select' && (
        <div
          className="brush-indicator"
          style={{
            left: brushPos.x,
            top:  brushPos.y,
            width:  brushSize,
            height: brushSize,
            borderColor: brushMode === 'erase' ? 'var(--c-eraser)' : 'var(--c-converter)',
          }}
        />
      )}

      <div className="tool-workspace-header">
        <h2>Eliminar fondo</h2>
        <p>Genera un PNG con transparencia. Puedes ajustar los bordes con el pincel.</p>
      </div>

      {/* Upload */}
      {!file && <UploadArea onFile={handleFile} />}

      {error && (
        <div className="error-banner">
          <AlertTriangle size={18} />{error}
        </div>
      )}

      {/* Preview + model selector */}
      {file && !isEditing && (
        <div className="preview-container">
          <img src={previewUrl} alt="Vista previa" className="image-preview" />

          {isProcessing ? (
            <div className="loading-state">
              <Loader2 className="spinner" size={44} />
              <div>Procesando con IA</div>
              <div className="loading-phase" aria-live="polite">{progressPhase}</div>
              <div
                className="progress-bar"
                style={{ width: '100%', maxWidth: 300 }}
                role="progressbar"
                aria-valuenow={progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="progress-fill" style={{ '--progress': progressPercent / 100 }} />
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--c-text-3)' }}>{progressPercent}%</div>
            </div>
          ) : (
            <>
              {/* Chips en vez de lista de tarjetas: los tres modelos caben en
                  una fila y el resto de ajustes se piden en la hoja inferior. */}
              <ChipGroup
                label="Modelo de IA"
                value={modelId}
                onChange={setModelId}
                options={models.map(m => ({
                  id: m.id,
                  label: m.label,
                  meta: badgeLabels[m.id] || m.license,
                }))}
              />
              <p className="model-desc">{selectedModel?.desc}</p>

              {/* Sin esto, ver un solo modelo parece un fallo de la app. */}
              {hiddenReason && (
                <p className="model-hidden-note">{hiddenReason}</p>
              )}

              {/* Primera vez con este modelo: se dice cuánto baja ANTES de tocar el
                  botón. Una vez guardado, el aviso desaparece. */}
              {needsDownload && modelSizeMB != null && (
                <div className={selectedModel?.heavy ? 'error-banner' : 'info-note'}>
                  <HardDriveDownload size={18} />
                  <span>
                    La primera vez descarga {modelSizeMB} MB
                    {selectedModel?.heavy || modelSizeMB >= 100 ? ' (mejor con WiFi)' : ''}.
                    Después funciona sin conexión.
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Editor */}
      {isEditing && (
        <div className="editor-container">
          <div className="toolbar">
            <div className="tool-group">
              <button className={`btn-tool${brushMode === 'erase' ? ' active' : ''}`}
                onClick={() => changeMode('erase')} title="Borrar (E)" aria-label="Pincel borrar">
                <Eraser size={18} />
              </button>
              <button className={`btn-tool${brushMode === 'restore' ? ' active' : ''}`}
                onClick={() => changeMode('restore')} title="Restaurar (R)" aria-label="Pincel restaurar">
                <Brush size={18} />
              </button>
              <button className={`btn-tool${brushMode === 'select' ? ' active' : ''}`}
                onClick={() => changeMode('select')}
                title="Seleccionar tocando el sujeto (S)"
                aria-label="Seleccionar por toque">
                <Crosshair size={18} />
              </button>
            </div>

            {/* El tamaño de pincel no significa nada cuando el toque se lo
                pasa a un modelo. En su hueco va lo único que sí hay que
                decidir en ese modo: hacia dónde va la corrección. */}
            {brushMode === 'select' ? (
              <div className="tool-group" role="group" aria-label="Dirección de la selección">
                <button
                  className={`chip${samOp === 'add' ? ' active' : ''}`}
                  onClick={() => changeSamOp('add')}
                  aria-pressed={samOp === 'add'}
                  title="Devolver a la figura lo que el recorte se comió"
                >
                  <Plus size={14} /> Recuperar
                </button>
                <button
                  className={`chip${samOp === 'subtract' ? ' active' : ''}`}
                  onClick={() => changeSamOp('subtract')}
                  aria-pressed={samOp === 'subtract'}
                  title="Quitar lo que el recorte dejó de más"
                >
                  <Minus size={14} /> Quitar
                </button>
              </div>
            ) : (
              <div className="tool-group">
                <span className="slider-label">Tamaño:</span>
                <input type="range" min="5" max="120" value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="brush-slider" aria-label="Tamaño del pincel" />
                <span className="slider-label">{brushSize}px</span>
              </div>
            )}

            <div className="tool-group">
              <button className="btn-tool" onClick={handleUndo}
                disabled={historyStep <= 0} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">
                <Undo2 size={18} />
              </button>
              <button className="btn-tool" onClick={handleRedo}
                disabled={historyStep >= history.length - 1} title="Rehacer (Ctrl+Y)" aria-label="Rehacer">
                <Redo2 size={18} />
              </button>
              {canvasScale > 1.05 && (
                <button
                  className="btn-tool"
                  onClick={() => { resetZoom(); tapMedium(); }}
                  title="Volver a encajar"
                  aria-label="Volver a encajar la imagen"
                >
                  <Maximize2 size={18} />
                </button>
              )}
              <button
                className={`btn-tool${showComparison ? ' active' : ''}`}
                onClick={() => setShowComparison(v => !v)}
                title="Comparar antes/después"
                aria-label="Comparar antes y después"
              >
                <Columns2 size={18} />
              </button>
            </div>

            {/* El reemplazo de fondo se movió a la hoja inferior: la barra
                estaba tan llena que en móvil ocupaba tres líneas y empujaba el
                lienzo fuera de pantalla. */}
            <div className="tool-group">
              <button className="btn-tool" onClick={() => setSheetOpen(true)}
                title="Ajustes de fondo" aria-label="Ajustes de fondo">
                <SlidersHorizontal size={18} />
              </button>
            </div>
          </div>

          {showComparison ? (
            <div
              className="comparison-wrapper"
              ref={compareWrapRef}
              onMouseDown={beginCompareDrag}
              onTouchStart={beginCompareDrag}
              style={{ cursor: 'col-resize' }}
            >
              {cutoutUrl && (
                <img src={cutoutUrl} alt="Resultado" className="comparison-img" />
              )}
              <div className="comparison-clip" style={{ width: `${comparePos}%` }}>
                <img src={previewUrl} alt="Original"
                  style={{ width: compareWidth || '100%' }} />
              </div>
              <div className="comparison-handle" style={{ left: `${comparePos}%` }} />
              <span className="comparison-label comparison-label-before">Original</span>
              <span className="comparison-label comparison-label-after">Sin fondo</span>
            </div>
          ) : (
            <>
            <div
              className="canvas-wrapper"
              onMouseLeave={() => setBrushPos(p => ({ ...p, visible: false }))}
              style={bgFill !== 'transparent' ? { background: bgFill } : undefined}
            >
              <canvas
                ref={attachCanvas}
                onMouseDown={startDrawing}
                onMouseMove={draw}
                onMouseUp={stopDrawing}
                onMouseLeave={stopDrawing}
                onTouchStart={startDrawing}
                onTouchMove={draw}
                onTouchEnd={stopDrawing}
                className={`editing-canvas cursor-${brushMode}`}
              />
              {canvasScale > 1.05 && (
                <span className="zoom-badge" aria-hidden="true">
                  {Math.round(canvasScale * 100)}%
                </span>
              )}
            </div>
            <p className="canvas-hint">
              Pellizca para acercar · doble toque para encajar
            </p>
            </>
          )}

          {/* Estado del modo selección. Descargar SlimSAM la primera vez son
              ~13 MB: hay que decirlo, no dejar el toque sin respuesta. */}
          {brushMode === 'select' && (
            <p className="select-hint" aria-live="polite">
              {samState === 'loading'
                ? <><Loader2 className="spinner" size={13} /> Preparando la selección… {samProgress}%</>
                : samState === 'error'
                  ? 'No se pudo cargar la selección por toque. Usa los pinceles.'
                  : samPointCount
                    ? 'Toca otra parte de esa misma zona para afinarla.'
                    : samOp === 'add'
                      ? 'Toca lo que el recorte se haya comido para devolverlo.'
                      : 'Toca lo que haya quedado de más para quitarlo.'}
            </p>
          )}
        </div>
      )}

      {/* El recorte casi nunca es el final: lo habitual es escalarlo o
          exportarlo a otro formato. Antes eso era descargar el PNG, salir a la
          galería y volver a subirlo en la otra herramienta. */}
      {isEditing && (
        <ChainNext
          from="eraser"
          stepLabel="Fondo eliminado"
          getResult={() => {
            const dataUrl = renderComposited();
            return dataUrl
              ? { dataUrl, name: 'paimon-cutout.png', type: 'image/png' }
              : null;
          }}
        />
      )}

      {burst && (
        <ResultBurst
          accent="var(--c-eraser-flat)"
          title="Fondo eliminado"
          stat={`${burst.w}×${burst.h}`}
          statLabel="px recortados"
          onDone={() => setBurst(null)}
        />
      )}

      {/* ── Acción principal en la zona del pulgar ── */}
      {file && !isProcessing && (
        <div className="action-dock">
          {isEditing ? (
            <button className="btn-primary" onClick={handleDownload}>
              <Download size={17} /> Guardar
            </button>
          ) : (
            <button className="btn-primary btn-accent-rose" onClick={() => handleRemoveBackground()}>
              <Zap size={18} /> Eliminar fondo
            </button>
          )}
          <button className="btn-secondary" onClick={resetState}>
            {isEditing ? 'Nuevo' : 'Cancelar'}
          </button>
        </div>
      )}
      {file && isProcessing && (
        <div className="action-dock">
          <button className="btn-secondary" onClick={cancelProcessing} style={{ flex: 1 }}>
            Cancelar procesado
          </button>
        </div>
      )}

      {/* ── Confirmación de descarga con datos móviles ── */}
      <Sheet open={confirmDownload} title="¿Descargar con datos móviles?" onClose={() => setConfirmDownload(false)}>
        <p className="model-desc" style={{ marginBottom: '1rem' }}>
          El modelo «{selectedModel?.label}» pesa {modelSizeMB} MB y todavía no está en tu
          teléfono. Se descarga una sola vez y luego funciona sin conexión.
        </p>
        <div className="action-dock" style={{ position: 'static' }}>
          <button className="btn-primary btn-accent-rose" onClick={() => handleRemoveBackground({ confirmed: true })}>
            <HardDriveDownload size={17} /> Descargar {modelSizeMB} MB
          </button>
          <button className="btn-secondary" onClick={() => setConfirmDownload(false)}>
            Esperar WiFi
          </button>
        </div>
      </Sheet>

      {/* ── Hoja de ajustes: fondo, suavizado y estado offline ── */}
      <Sheet open={sheetOpen} title="Ajustes" onClose={() => setSheetOpen(false)}>
        <div className="control-group">
          <span className="control-label">Fondo del recorte</span>
          <div className="bg-fill-group tool-group">
            <button
              className={`bg-swatch${bgFill === 'transparent' ? ' active' : ''}`}
              onClick={() => setBgFill('transparent')}
              title="Transparente"
              aria-label="Fondo transparente"
              style={{ backgroundImage: 'linear-gradient(45deg,#ccc 25%,transparent 25%,transparent 75%,#ccc 75%),linear-gradient(45deg,#ccc 25%,#fff 25%,#fff 75%,#ccc 75%)', backgroundSize: '8px 8px', backgroundPosition: '0 0,4px 4px' }}
            />
            {['#ffffff', '#000000', '#3b82f6', '#f43f5e', '#10b981'].map((c) => (
              <button
                key={c}
                className={`bg-swatch${bgFill === c ? ' active' : ''}`}
                onClick={() => setBgFill(c)}
                title={c}
                aria-label={`Fondo color ${c}`}
                style={{ background: c }}
              />
            ))}
            <label className="bg-swatch bg-swatch-custom" title="Color personalizado"
              style={{ background: 'conic-gradient(red,orange,yellow,green,cyan,blue,magenta,red)' }}>
              <input
                type="color"
                aria-label="Color de fondo personalizado"
                value={bgFill.startsWith('#') ? bgFill : '#a855f7'}
                onChange={(e) => setBgFill(e.target.value)}
                style={{ opacity: 0, width: 0, height: 0, padding: 0, border: 0 }}
              />
            </label>
          </div>
        </div>

        <div className="control-group">
          <label className="control-label toggle-row" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', justifyContent: 'flex-start' }}>
            <input
              type="checkbox"
              checked={featherEdges}
              onChange={(e) => setFeatherEdges(e.target.checked)}
            />
            Suavizar bordes (recomendado para pelo y bordes finos)
          </label>
        </div>

        <OfflineModels selectedModelId={modelId} />
      </Sheet>
    </div>
  );
}
