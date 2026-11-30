import * as tf from '@tensorflow/tfjs';
import * as handPoseDetection from '@tensorflow-models/hand-pose-detection';

/**
 * Módulo de inferência de mão em tempo real (Seção 6.3 do Blueprint).
 *
 * Regras estritas cumpridas:
 * - Zero acoplamento com Three.js (recebe apenas o canvas pré-processado e devolve pontos puros).
 * - Backend WebGL inicializado explicitamente antes da criação do detector.
 * - Modelo MediaPipeHands (runtime 'tfjs', modelType 'lite', maxHands: 1).
 * - Trava contra inferências concorrentes para estabilidade de FPS e memória GPU.
 */

let detector = null;
let initPromise = null;
let isInferring = false;

/**
 * Inicializa o TensorFlow.js no backend WebGL e carrega o detector de 1 mão (lite).
 */
export function initHandDetector() {
  if (detector) {
    return Promise.resolve({ ok: true });
  }

  if (!initPromise) {
    initPromise = (async () => {
      try {
        await tf.setBackend('webgl');
      } catch (webglErr) {
        console.warn('[model] Backend WebGL indisponível, usando fallback CPU:', webglErr);
        await tf.setBackend('cpu');
      }
      await tf.ready();

      detector = await handPoseDetection.createDetector(
        handPoseDetection.SupportedModels.MediaPipeHands,
        {
          runtime: 'tfjs',
          modelType: 'lite',
          maxHands: 1
        }
      );

      return { ok: true };
    })().catch((err) => {
      initPromise = null;
      detector = null;
      throw err;
    });
  }

  return initPromise;
}

/**
 * Executa a detecção de mão sobre o canvas pré-processado (pdiOutputCanvas).
 * Retorna um array de 21 pontos { x, y, name } normalizados em [0.0, 1.0],
 * ou null se nenhuma mão for detectada (ou se uma inferência anterior ainda estiver em curso).
 */
export async function detectHand(sourceCanvas) {
  if (!detector || !sourceCanvas || isInferring) {
    return null;
  }

  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (width <= 0 || height <= 0) {
    return null;
  }

  isInferring = true;
  try {
    // O canvas de entrada já foi espelhado horizontalmente na captura (flipHorizontal: false).
    // staticImageMode: false ativa o rastreamento contínuo de landmarks entre frames (maior FPS).
    const hands = await detector.estimateHands(sourceCanvas, {
      flipHorizontal: false,
      staticImageMode: false
    });

    if (!hands || hands.length === 0) {
      return null;
    }

    const keypoints = hands[0]?.keypoints;
    if (!Array.isArray(keypoints) || keypoints.length < 21) {
      return null;
    }

    // Normaliza as coordenadas de pixel [0..width, 0..height] para [0.0..1.0]
    return keypoints.map((kp) => ({
      x: Math.min(Math.max(kp.x / width, 0), 1),
      y: Math.min(Math.max(kp.y / height, 0), 1),
      name: kp.name || ''
    }));
  } catch (err) {
    console.warn('[model] Erro durante estimativa de mão:', err);
    return null;
  } finally {
    isInferring = false;
  }
}

/**
 * Retorna a contagem atual de tensores alocados na memória do TensorFlow.js
 * para monitoramento de estabilidade e prevenção de vazamentos.
 */
export function getTensorCount() {
  try {
    return tf.memory().numTensors;
  } catch {
    return 0;
  }
}

export function isHandDetectorReady() {
  return Boolean(detector);
}

export function disposeHandDetector() {
  if (detector && typeof detector.dispose === 'function') {
    detector.dispose();
  }
  detector = null;
  initPromise = null;
}
