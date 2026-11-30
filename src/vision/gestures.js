import { normalizeLandmarks } from './gestureClassifier.js';

/**
 * Pipeline de reconhecimento e estabilização temporal de gestos de 1 mão (src/vision/).
 *
 * Fluxo completo por quadro:
 *  1. Pré-processamento geométrico (normalizeLandmarks): fixa o pulso (0) em (0, 0),
 *     escala pela maior distância absoluta e achata em vetor 1D de 42 posições.
 *  2. Classificação:
 *     - Quando há um modelo neural MLP carregado/treinado: executa inferência com
 *       limiar de confiança >= 0.85 (predições abaixo do limiar viram IDLE/NEUTRO).
 *     - Caso contrário: utiliza o classificador geométrico determinístico como fallback.
 *  3. Pós-processamento temporal:
 *     - Buffer de Debounce: exige N frames consecutivos idênticos (padrão: 5) antes
 *       de trocar o estado ativo da câmera, evitando oscilações durante transições.
 *     - Suavização de Movimento (EMA + Lerp): suaviza a âncora/pinça e aplica
 *       interpolação linear (lerp) nos deltas enviados à câmera 3D.
 */

const MIN_PALM_SIZE = 0.03;

const ANCHOR_DEADZONE = 0.0025;
const ZOOM_DEADZONE = 0.012;

const MAX_ANCHOR_DELTA = 0.12;
const MAX_ZOOM_DELTA = 0.10;
const DAMP_EPSILON = 0.0002;

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Interpolação linear (lerp): aproxima gradualmente `current` de `target` pelo
 * fator `t` em (0, 1], atuando como filtro passa-baixas de amortecimento no movimento.
 */
function lerp(current, target, t) {
  return current + (target - current) * t;
}

function fingerExtensionRatio(kp, tipIdx, pipIdx) {
  const tipDist = dist2D(kp[tipIdx], kp[0]);
  const pipDist = Math.max(dist2D(kp[pipIdx], kp[0]), 1e-5);
  return tipDist / pipDist;
}

/**
 * Fallback geométrico determinístico (usado automaticamente enquanto não houver
 * um modelo neural MLP treinado ou importado).
 */
function classifyGeometricPosture(keypoints, currentState) {
  const palmSize = dist2D(keypoints[0], keypoints[9]);
  const indexRatio = fingerExtensionRatio(keypoints, 8, 6);
  const middleRatio = fingerExtensionRatio(keypoints, 12, 10);
  const ringRatio = fingerExtensionRatio(keypoints, 16, 14);
  const pinkyRatio = fingerExtensionRatio(keypoints, 20, 18);

  const pinchRatio = dist2D(keypoints[4], keypoints[8]) / palmSize;
  const indexTipToMcpRatio = dist2D(keypoints[8], keypoints[5]) / palmSize;

  // 1. Palma Aberta -> PAN
  const panThreshold = currentState === 'PAN' ? 1.07 : 1.15;
  if (
    indexRatio > panThreshold &&
    middleRatio > panThreshold &&
    ringRatio > panThreshold &&
    pinkyRatio > panThreshold
  ) {
    return 'PAN';
  }

  // 2. Histerese ativa em ZOOM
  if (currentState === 'ZOOM') {
    const stillZoom =
      ringRatio < 1.15 &&
      pinkyRatio < 1.15 &&
      middleRatio < 1.24 &&
      indexRatio > 1.00 &&
      indexTipToMcpRatio > 0.42;
    if (stillZoom) return 'ZOOM';
  }

  // 3. Punho Fechado -> ORBIT (avaliado antes da entrada em ZOOM para evitar conflito)
  if (currentState === 'ORBIT') {
    if (
      indexRatio < 1.12 &&
      middleRatio < 1.12 &&
      ringRatio < 1.12 &&
      pinkyRatio < 1.12
    ) {
      return 'ORBIT';
    }
  } else if (
    indexRatio < 1.04 &&
    middleRatio < 1.08 &&
    ringRatio < 1.08 &&
    pinkyRatio < 1.08 &&
    (indexRatio < 1.0 || indexTipToMcpRatio < 0.68)
  ) {
    return 'ORBIT';
  }

  // 4. Pinça Ativa -> ZOOM
  const otherThreeFolded = middleRatio < 1.12 && ringRatio < 1.12 && pinkyRatio < 1.12;
  const indexOpenForPinch = indexRatio > 1.12;
  const indexClosedPinchArc =
    indexRatio > 1.04 &&
    pinchRatio < 0.48 &&
    indexTipToMcpRatio > 0.48;

  if (otherThreeFolded && (indexOpenForPinch || indexClosedPinchArc)) {
    return 'ZOOM';
  }

  return 'IDLE';
}

/**
 * Extrai âncora espacial da palma e abertura de pinça invariantes à escala.
 */
function extractSpatialMetrics(keypoints) {
  if (!Array.isArray(keypoints) || keypoints.length < 21) {
    return { hasHand: false, palmSize: 0, pinchRatio: 0, rawAnchor: null };
  }

  const palmSize = dist2D(keypoints[0], keypoints[9]);
  if (palmSize < MIN_PALM_SIZE) {
    return { hasHand: false, palmSize, pinchRatio: 0, rawAnchor: null };
  }

  const pinchRatio = dist2D(keypoints[4], keypoints[8]) / palmSize;
  const rawAnchor = {
    x: (keypoints[0].x + keypoints[9].x) * 0.5,
    y: (keypoints[0].y + keypoints[9].y) * 0.5
  };

  return { hasHand: true, palmSize, pinchRatio, rawAnchor };
}

/**
 * Cria o reconhecedor stateful de gestos de 1 mão.
 * Aceita opcionalmente uma instância `classifier` (MLP de gestureClassifier.js).
 */
export function createGestureRecognizer({ classifier = null } = {}) {
  let confirmedState = 'IDLE';
  let pendingState = 'IDLE';
  let pendingFrames = 0;

  let smoothAnchor = null;
  let smoothPinch = null;
  let prevAnchor = null;
  let prevPinch = null;

  // Deltas amortecidos por interpolação linear (lerp) entre frames consecutivos
  let dampedDeltaX = 0;
  let dampedDeltaY = 0;
  let dampedDeltaZoom = 0;

  function reset() {
    confirmedState = 'IDLE';
    pendingState = 'IDLE';
    pendingFrames = 0;
    smoothAnchor = null;
    smoothPinch = null;
    prevAnchor = null;
    prevPinch = null;
    dampedDeltaX = 0;
    dampedDeltaY = 0;
    dampedDeltaZoom = 0;
  }

  /**
   * Processa os 21 keypoints normalizados do frame atual e retorna GestureFrame:
   * {
   *   state, pendingState, debounceProgress,
   *   deltaX, deltaY, deltaZoom,
   *   anchor, pinchRatio,
   *   confidence, classifierMode, normalizedVector
   * }
   */
  function update(keypoints, visionConfig = {}) {
    const emaAlpha = clamp(Number(visionConfig.emaAlpha) || 0.28, 0.05, 0.8);
    const pinchAlpha = clamp(emaAlpha * 0.72, 0.04, 0.6);
    const debounceFrames = Math.max(Math.round(Number(visionConfig.debounceFrames) || 5), 1);
    const confidenceThreshold = clamp(Number(visionConfig.confidenceThreshold) || 0.85, 0.5, 0.99);
    const motionLerp = clamp(Number(visionConfig.motionLerp) || 0.35, 0.08, 1.0);

    const { hasHand, pinchRatio, rawAnchor } = extractSpatialMetrics(keypoints);
    const normalizedVector = hasHand ? normalizeLandmarks(keypoints) : null;

    // 1. Classificação: MLP (com limiar de confiança 0.85) ou fallback geométrico
    let rawState = 'IDLE';
    let confidence = 0;
    let classifierMode = classifier?.isReady?.() ? 'mlp' : 'geometric';

    if (hasHand && normalizedVector) {
      if (classifier?.isReady?.()) {
        const prediction = classifier.predict(normalizedVector, confidenceThreshold);
        if (prediction) {
          rawState = prediction.state; // Se confiança < 0.85, prediction.state já retorna 'IDLE'
          confidence = prediction.confidence;
          classifierMode = 'mlp';
        }
      } else {
        rawState = classifyGeometricPosture(keypoints, confirmedState);
        confidence = rawState === 'IDLE' ? 0 : 1;
        classifierMode = 'geometric';
      }
    }

    // 2. Suavização exponencial (EMA) da âncora espacial e da abertura de pinça
    if (rawAnchor) {
      if (!smoothAnchor) {
        smoothAnchor = { x: rawAnchor.x, y: rawAnchor.y };
      } else {
        smoothAnchor = {
          x: emaAlpha * rawAnchor.x + (1 - emaAlpha) * smoothAnchor.x,
          y: emaAlpha * rawAnchor.y + (1 - emaAlpha) * smoothAnchor.y
        };
      }

      if (smoothPinch === null) {
        smoothPinch = pinchRatio;
      } else {
        smoothPinch = pinchAlpha * pinchRatio + (1 - pinchAlpha) * smoothPinch;
      }
    } else {
      smoothAnchor = null;
      smoothPinch = null;
    }

    // 3. Máquina de Estados com Buffer de Debounce:
    //    Exige `debounceFrames` (padrão 5) leituras consecutivas idênticas para
    //    trocar o estado ativo da câmera, filtrando transições intermediárias.
    //    Quando a mão sai do quadro, utiliza janela curta (<= 3) para parada imediata.
    const requiredFrames = !hasHand && rawState === 'IDLE'
      ? Math.min(debounceFrames, 3)
      : debounceFrames;

    let stateJustChanged = false;
    let debounceProgress = 0;

    if (rawState === confirmedState) {
      pendingState = confirmedState;
      pendingFrames = 0;
      debounceProgress = 0;
    } else {
      if (rawState === pendingState) {
        pendingFrames += 1;
      } else {
        pendingState = rawState;
        pendingFrames = 1;
      }

      debounceProgress = Math.min(pendingFrames / requiredFrames, 1);

      if (pendingFrames >= requiredFrames) {
        confirmedState = rawState;
        pendingState = confirmedState;
        pendingFrames = 0;
        debounceProgress = 0;
        stateJustChanged = true;
      }
    }

    // 4. Cálculo de deltas com proteção anti-salto, deadzone, clamp e amortecimento (lerp)
    let targetDeltaX = 0;
    let targetDeltaY = 0;
    let targetDeltaZoom = 0;

    if (confirmedState === 'IDLE' || !smoothAnchor) {
      prevAnchor = null;
      prevPinch = null;
      dampedDeltaX = 0;
      dampedDeltaY = 0;
      dampedDeltaZoom = 0;
    } else if (stateJustChanged) {
      // Primeiro frame de um estado confirmado: ancora a referência e zera deltas (anti-salto)
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;
      dampedDeltaX = 0;
      dampedDeltaY = 0;
      dampedDeltaZoom = 0;
    } else if (confirmedState === 'ORBIT' || confirmedState === 'PAN') {
      if (prevAnchor) {
        const rawDx = smoothAnchor.x - prevAnchor.x;
        const rawDy = smoothAnchor.y - prevAnchor.y;
        targetDeltaX = Math.abs(rawDx) < ANCHOR_DEADZONE
          ? 0
          : clamp(rawDx, -MAX_ANCHOR_DELTA, MAX_ANCHOR_DELTA);
        targetDeltaY = Math.abs(rawDy) < ANCHOR_DEADZONE
          ? 0
          : clamp(rawDy, -MAX_ANCHOR_DELTA, MAX_ANCHOR_DELTA);
      }
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;

      dampedDeltaX = lerp(dampedDeltaX, targetDeltaX, motionLerp);
      dampedDeltaY = lerp(dampedDeltaY, targetDeltaY, motionLerp);
      dampedDeltaZoom = 0;

      if (Math.abs(dampedDeltaX) < DAMP_EPSILON) dampedDeltaX = 0;
      if (Math.abs(dampedDeltaY) < DAMP_EPSILON) dampedDeltaY = 0;
    } else if (confirmedState === 'ZOOM') {
      if (prevPinch !== null && smoothPinch !== null) {
        const rawDz = smoothPinch - prevPinch;
        targetDeltaZoom = Math.abs(rawDz) < ZOOM_DEADZONE
          ? 0
          : clamp(rawDz, -MAX_ZOOM_DELTA, MAX_ZOOM_DELTA);
      }
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;

      dampedDeltaX = 0;
      dampedDeltaY = 0;
      dampedDeltaZoom = lerp(dampedDeltaZoom, targetDeltaZoom, motionLerp);

      if (Math.abs(dampedDeltaZoom) < DAMP_EPSILON) dampedDeltaZoom = 0;
    }

    return {
      state: confirmedState,
      pendingState,
      debounceProgress,
      deltaX: dampedDeltaX,
      deltaY: dampedDeltaY,
      deltaZoom: dampedDeltaZoom,
      anchor: smoothAnchor ? { x: smoothAnchor.x, y: smoothAnchor.y } : { x: 0.5, y: 0.5 },
      pinchRatio: smoothPinch ?? 0,
      confidence,
      classifierMode,
      normalizedVector
    };
  }

  return {
    update,
    reset
  };
}
