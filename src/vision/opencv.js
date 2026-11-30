/**
 * Pipeline de Processamento Digital de Imagens (OpenCV.js — Seção 6.2).
 *
 * Regras estritas cumpridas:
 * - Zero acoplamento com Three.js (opera apenas sobre canvases 2D e pdiConfig).
 * - Inicialização assíncrona blindada aguardando o runtime WASM.
 * - Gestão rigorosa de memória: toda cv.Mat, cv.MatVector e instância CLAHE
 *   é declarada antes do bloco try e destruída incondicionalmente em finally.
 */

let cvInstance = null;
let initPromise = null;

function ensureOddInRange(value, min, max) {
  const clamped = Math.min(Math.max(Math.round(value), min), max);
  if (clamped % 2 === 1) return clamped;
  return clamped + 1 <= max ? clamped + 1 : clamped - 1;
}

function safeDelete(resource) {
  if (!resource || typeof resource.delete !== 'function') return;
  if (typeof resource.isDeleted === 'function' && resource.isDeleted()) return;
  resource.delete();
}

function copyCanvasDirect(srcCanvas, dstCanvas) {
  if (!srcCanvas || !dstCanvas) return;
  const ctx = dstCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(srcCanvas, 0, 0, dstCanvas.width, dstCanvas.height);
}

/**
 * Resolve diferentes formatos de empacotamento do OpenCV.js (Promise do Emscripten 3+/4+,
 * factory function ou objeto global com onRuntimeInitialized).
 */
async function resolveOpenCVModule(rawModule) {
  let candidate = rawModule?.default ?? rawModule;

  if (typeof candidate === 'function') {
    candidate = candidate();
  }

  if (candidate && typeof candidate.then === 'function') {
    candidate = await candidate;
  }

  if (!candidate && typeof globalThis.cv !== 'undefined') {
    candidate = globalThis.cv;
    if (typeof candidate.then === 'function') {
      candidate = await candidate;
    }
  }

  if (!candidate) {
    throw new Error('Módulo OpenCV.js não retornou uma instância válida.');
  }

  // Fallback para builds clássicos que inicializam via onRuntimeInitialized
  if (typeof candidate.Mat !== 'function') {
    await new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error('Timeout aguardando inicialização do runtime WASM do OpenCV.js.'));
      }, 20000);

      const previousCallback = candidate.onRuntimeInitialized;
      candidate.onRuntimeInitialized = () => {
        clearTimeout(timeoutId);
        if (typeof previousCallback === 'function') {
          previousCallback();
        }
        resolve();
      };
    });
  }

  if (typeof candidate.Mat !== 'function') {
    throw new Error('Runtime WASM do OpenCV.js inicializou sem expor cv.Mat.');
  }

  return candidate;
}

/**
 * Inicializa o runtime WebAssembly do OpenCV.js de forma assíncrona e idempotente.
 */
export function initOpenCV() {
  if (cvInstance) {
    return Promise.resolve({ ok: true });
  }

  if (!initPromise) {
    initPromise = (async () => {
      const mod = await import('@techstark/opencv-js');
      cvInstance = await resolveOpenCVModule(mod);
      return { ok: true };
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }

  return initPromise;
}

export function isOpenCVReady() {
  return Boolean(cvInstance && typeof cvInstance.Mat === 'function');
}

/**
 * Executa o pipeline completo de 4 técnicas de PDI sobre um frame 320x240:
 *  1. Espaço de cor CIE Lab + Equalização Adaptativa CLAHE no canal de luminância L
 *  2. Filtragem espacial (Suavização Gaussiana ou Filtro Bilateral preservador de bordas)
 *  3. Detecção de bordas (Canny) + Morfologia Matemática (elemento estruturante elíptico)
 *  4. Composição da saída visual (displayCanvas) conforme pdiConfig.displayMode
 *
 * pdiOutputCanvas recebe o frame pré-processado (etapas 1 + 2) que alimenta o TensorFlow.js.
 * displayCanvas alimenta simultaneamente o PiP 2D e a CanvasTexture do Monitor PDI 3D.
 */
export function processFrame(inputCanvas, pdiOutputCanvas, displayCanvas, pdiConfig) {
  if (!inputCanvas || !pdiOutputCanvas || !displayCanvas) {
    return { ok: false };
  }

  // Bypass limpo quando o pipeline PDI é desativado pelo usuário no lil-gui
  if (!pdiConfig?.enabled) {
    copyCanvasDirect(inputCanvas, pdiOutputCanvas);
    copyCanvasDirect(inputCanvas, displayCanvas);
    return { ok: true };
  }

  if (!cvInstance) {
    return { ok: false };
  }

  const cv = cvInstance;

  // Declaração antecipada de TODOS os recursos WASM (garantia de liberação em finally)
  let rgbaMat = null;
  let rgbMat = null;
  let labMat = null;
  let labChannels = null;
  let lChannel = null;
  let equalizedL = null;
  let clahe = null;
  let equalizedRgb = null;
  let blurredRgb = null;
  let grayMat = null;
  let edgesRaw = null;
  let morphKernel = null;
  let edgesMorph = null;
  let displayMat = null;

  try {
    // Leitura do canvas RGBA (CV_8UC4) e conversão para RGB (CV_8UC3)
    rgbaMat = cv.imread(inputCanvas);
    rgbMat = new cv.Mat();
    cv.cvtColor(rgbaMat, rgbMat, cv.COLOR_RGBA2RGB);

    // -------------------------------------------------------------------------
    // ETAPA 1: Espaço de Cor CIE L*a*b* + Equalização de Histograma (CLAHE)
    // Isola o canal de luminância L* (índice 0) para equalizar iluminação
    // irregular sem distorcer os canais cromáticos a* e b* (tom de pele).
    // -------------------------------------------------------------------------
    equalizedRgb = new cv.Mat();
    if (pdiConfig.enableCLAHE) {
      labMat = new cv.Mat();
      cv.cvtColor(rgbMat, labMat, cv.COLOR_RGB2Lab);

      labChannels = new cv.MatVector();
      cv.split(labMat, labChannels);

      // labChannels.get(0) aloca uma nova referência cv.Mat que DEVE ser deletada em finally
      lChannel = labChannels.get(0);
      equalizedL = new cv.Mat();

      const clipLimit = Math.min(Math.max(Number(pdiConfig.claheClipLimit) || 2.0, 1.0), 6.0);
      const tileGrid = new cv.Size(8, 8);
      clahe =
        typeof cv.CLAHE === 'function'
          ? new cv.CLAHE(clipLimit, tileGrid)
          : cv.createCLAHE(clipLimit, tileGrid);

      clahe.apply(lChannel, equalizedL);
      labChannels.set(0, equalizedL);

      cv.merge(labChannels, labMat);
      cv.cvtColor(labMat, equalizedRgb, cv.COLOR_Lab2RGB);
    } else {
      rgbMat.copyTo(equalizedRgb);
    }

    // -------------------------------------------------------------------------
    // ETAPA 2: Suavização / Filtragem Espacial
    // - Gaussiano: convolução isotrópica com núcleo k x k (reduz ruído de alta frequência).
    // - Bilateral: pondera distância espacial e diferença fotométrica, preservando
    //   as bordas dos dedos enquanto suaviza regiões homogêneas.
    // -------------------------------------------------------------------------
    blurredRgb = new cv.Mat();
    const k = ensureOddInRange(pdiConfig.blurKernel ?? 5, 3, 9);

    if (pdiConfig.blurType === 'bilateral') {
      // bilateralFilter exige CV_8UC1 ou CV_8UC3 e src !== dst (não suporta in-place)
      cv.bilateralFilter(equalizedRgb, blurredRgb, k, 50, 50, cv.BORDER_DEFAULT);
    } else {
      cv.GaussianBlur(equalizedRgb, blurredRgb, new cv.Size(k, k), 0, 0, cv.BORDER_DEFAULT);
    }

    // Exporta o frame pré-processado (CLAHE + Blur) que alimentará o TensorFlow.js
    cv.imshow(pdiOutputCanvas, blurredRgb);

    // -------------------------------------------------------------------------
    // ETAPA 3: Detecção de Bordas (Canny) + Morfologia Matemática
    // - Canny calcula gradientes Sobel, aplica supressão não-máxima e histerese
    //   entre cannyLow e cannyHigh.
    // - Morfologia com kernel elíptico fecha falhas (MORPH_CLOSE) ou remove
    //   ruídos isolados (MORPH_OPEN) nos contornos binários.
    // -------------------------------------------------------------------------
    grayMat = new cv.Mat();
    cv.cvtColor(blurredRgb, grayMat, cv.COLOR_RGB2GRAY);

    edgesRaw = new cv.Mat();
    const low = Math.min(Math.max(Number(pdiConfig.cannyLow) || 60, 10), 200);
    const high = Math.min(Math.max(Number(pdiConfig.cannyHigh) || 140, 50), 300);
    cv.Canny(grayMat, edgesRaw, low, Math.max(high, low + 1));

    const morphSize = ensureOddInRange(pdiConfig.morphKernelSize ?? 3, 3, 7);
    morphKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(morphSize, morphSize));

    edgesMorph = new cv.Mat();
    const morphOp = pdiConfig.morphOp === 'open' ? cv.MORPH_OPEN : cv.MORPH_CLOSE;
    cv.morphologyEx(edgesRaw, edgesMorph, morphOp, morphKernel);

    // -------------------------------------------------------------------------
    // ETAPA 4: Composição Visual em displayCanvas (PiP + Monitor PDI 3D)
    // -------------------------------------------------------------------------
    switch (pdiConfig.displayMode) {
      case 'original':
        cv.imshow(displayCanvas, rgbMat);
        break;
      case 'equalized':
        cv.imshow(displayCanvas, equalizedRgb);
        break;
      case 'blurred':
        cv.imshow(displayCanvas, blurredRgb);
        break;
      case 'edges':
        cv.imshow(displayCanvas, edgesMorph);
        break;
      case 'preprocessed':
      default:
        if (pdiConfig.enableEdgesOverlay) {
          // Sobrepõe as bordas morfológicas em ciano (R=0, G=240, B=255) sobre a imagem pré-processada
          displayMat = blurredRgb.clone();
          displayMat.setTo(new cv.Scalar(0, 240, 255), edgesMorph);
          cv.imshow(displayCanvas, displayMat);
        } else {
          cv.imshow(displayCanvas, blurredRgb);
        }
        break;
    }

    return { ok: true };
  } catch (error) {
    console.error('[opencv] Erro durante processamento do frame PDI:', error);
    return { ok: false };
  } finally {
    // Liberação incondicional de todos os objetos WASM alocados neste frame
    safeDelete(displayMat);
    safeDelete(edgesMorph);
    safeDelete(morphKernel);
    safeDelete(edgesRaw);
    safeDelete(grayMat);
    safeDelete(blurredRgb);
    safeDelete(equalizedRgb);
    safeDelete(clahe);
    safeDelete(equalizedL);
    safeDelete(lChannel);
    safeDelete(labChannels);
    safeDelete(labMat);
    safeDelete(rgbMat);
    safeDelete(rgbaMat);
  }
}
