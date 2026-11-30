/**
 * Classificador geométrico determinístico de 1 mão, máquina de estados com
 * debounce temporal, suavização exponencial (EMA) e deadzone (Seção 6.4).
 *
 * Índices dos 21 landmarks MediaPipe utilizados:
 *  0: Punho (wrist)
 *  4: Ponta do polegar (thumb_tip)
 *  5, 6, 8: Base MCP, articulação PIP e ponta TIP do indicador
 *  9, 10, 12: Base MCP, PIP e TIP do dedo médio
 *  14, 16: PIP e TIP do dedo anelar
 *  18, 20: PIP e TIP do dedo mínimo
 */

const MIN_PALM_SIZE = 0.03;
const EXTENSION_RATIO = 1.15;
const ORBIT_INDEX_CURL_RATIO = 1.05;
const PINCH_ACTIVE_THRESHOLD = 0.45;
const FIST_INDEX_PROXIMITY_RATIO = 0.45;

const ANCHOR_DEADZONE = 0.0025;
const ZOOM_DEADZONE = 0.008;

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Verifica se um dedo (TIP / PIP) está estendido comparando as distâncias
 * euclidianas até o punho (kp[0]). A razão 1.15 torna o teste invariante à escala.
 */
function isFingerExtended(kp, tipIdx, pipIdx) {
  const tipDist = dist2D(kp[tipIdx], kp[0]);
  const pipDist = dist2D(kp[pipIdx], kp[0]);
  return tipDist > pipDist * EXTENSION_RATIO;
}

/**
 * Classifica a postura bruta de 1 mão conforme a tabela determinística da Seção 6.4:
 * - PAN   (Palma Aberta): 4 dedos estendidos
 * - ZOOM  (Pinça Ativa): médio/anelar/mínimo dobrados e (indicador estendido ou pinça < 0.45),
 *                        excluindo punho fechado onde dist(kp[8], kp[5]) / palmSize < 0.45
 * - ORBIT (Punho Fechado): 4 dedos dobrados e dist(kp[8], kp[0]) < dist(kp[6], kp[0]) * 1.05
 * - IDLE  (Neutro / Sem mão / Ambíguo)
 */
function classifyRawPosture(keypoints) {
  if (!Array.isArray(keypoints) || keypoints.length < 21) {
    return { rawState: 'IDLE', palmSize: 0, pinchRatio: 0, rawAnchor: null };
  }

  // Referência de escala invariante à distância da câmera: punho (0) até base do dedo médio (9)
  const palmSize = dist2D(keypoints[0], keypoints[9]);
  if (palmSize < MIN_PALM_SIZE) {
    return { rawState: 'IDLE', palmSize, pinchRatio: 0, rawAnchor: null };
  }

  const indexExt = isFingerExtended(keypoints, 8, 6);
  const middleExt = isFingerExtended(keypoints, 12, 10);
  const ringExt = isFingerExtended(keypoints, 16, 14);
  const pinkyExt = isFingerExtended(keypoints, 20, 18);

  // Abertura de pinça entre ponta do polegar (4) e ponta do indicador (8), normalizada pela palma
  const pinchRatio = dist2D(keypoints[4], keypoints[8]) / palmSize;

  // Distância da ponta do indicador (8) até sua base MCP (5) para distinguir pinça de punho fechado
  const indexTipToMcpRatio = dist2D(keypoints[8], keypoints[5]) / palmSize;

  // Âncora geométrica estável: ponto médio entre o punho (0) e a base do dedo médio (9)
  const rawAnchor = {
    x: (keypoints[0].x + keypoints[9].x) * 0.5,
    y: (keypoints[0].y + keypoints[9].y) * 0.5
  };

  // 1. Palma Aberta -> PAN
  if (indexExt && middleExt && ringExt && pinkyExt) {
    return { rawState: 'PAN', palmSize, pinchRatio, rawAnchor };
  }

  // 2. Pinça Ativa -> ZOOM (excluindo punho totalmente fechado)
  const otherThreeFolded = !middleExt && !ringExt && !pinkyExt;
  const isTightFistIndex = indexTipToMcpRatio < FIST_INDEX_PROXIMITY_RATIO;
  if (otherThreeFolded && (indexExt || pinchRatio < PINCH_ACTIVE_THRESHOLD) && !isTightFistIndex) {
    return { rawState: 'ZOOM', palmSize, pinchRatio, rawAnchor };
  }

  // 3. Punho Fechado -> ORBIT
  const allFourFolded = !indexExt && otherThreeFolded;
  const indexTightlyCurled =
    dist2D(keypoints[8], keypoints[0]) < dist2D(keypoints[6], keypoints[0]) * ORBIT_INDEX_CURL_RATIO;
  if (allFourFolded && indexTightlyCurled) {
    return { rawState: 'ORBIT', palmSize, pinchRatio, rawAnchor };
  }

  // 4. Postura intermediária / ambígua -> IDLE
  return { rawState: 'IDLE', palmSize, pinchRatio, rawAnchor };
}

/**
 * Cria a instância stateful do reconhecedor de gestos de 1 mão.
 */
export function createGestureRecognizer() {
  let confirmedState = 'IDLE';
  let pendingState = 'IDLE';
  let pendingFrames = 0;

  let smoothAnchor = null;
  let smoothPinch = null;
  let prevAnchor = null;
  let prevPinch = null;

  function reset() {
    confirmedState = 'IDLE';
    pendingState = 'IDLE';
    pendingFrames = 0;
    smoothAnchor = null;
    smoothPinch = null;
    prevAnchor = null;
    prevPinch = null;
  }

  /**
   * Processa os 21 keypoints normalizados do frame atual e retorna GestureFrame:
   * { state, pendingState, debounceProgress, deltaX, deltaY, deltaZoom, anchor, pinchRatio }
   */
  function update(keypoints, visionConfig = {}) {
    const emaAlpha = Math.min(Math.max(Number(visionConfig.emaAlpha) || 0.28, 0.05), 0.8);
    const debounceFrames = Math.max(Math.round(Number(visionConfig.debounceFrames) || 6), 1);

    const { rawState, pinchRatio, rawAnchor } = classifyRawPosture(keypoints);

    // 1. Suavização exponencial (EMA) da âncora e da abertura de pinça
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
        smoothPinch = emaAlpha * pinchRatio + (1 - emaAlpha) * smoothPinch;
      }
    } else {
      smoothAnchor = null;
      smoothPinch = null;
    }

    // 2. Máquina de estados com debounce temporal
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

      debounceProgress = Math.min(pendingFrames / debounceFrames, 1);

      if (pendingFrames >= debounceFrames) {
        confirmedState = rawState;
        pendingState = confirmedState;
        pendingFrames = 0;
        debounceProgress = 0;
        stateJustChanged = true;
      }
    }

    // 3. Cálculo de deltas contínuos com proteção anti-salto na troca de estado e deadzone
    let deltaX = 0;
    let deltaY = 0;
    let deltaZoom = 0;

    if (confirmedState === 'IDLE' || !smoothAnchor) {
      prevAnchor = null;
      prevPinch = null;
    } else if (stateJustChanged) {
      // Primeiro frame de um novo estado confirmado: inicializa referência com delta = 0
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;
    } else if (confirmedState === 'ORBIT' || confirmedState === 'PAN') {
      if (prevAnchor) {
        const rawDx = smoothAnchor.x - prevAnchor.x;
        const rawDy = smoothAnchor.y - prevAnchor.y;
        deltaX = Math.abs(rawDx) < ANCHOR_DEADZONE ? 0 : rawDx;
        deltaY = Math.abs(rawDy) < ANCHOR_DEADZONE ? 0 : rawDy;
      }
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;
    } else if (confirmedState === 'ZOOM') {
      if (prevPinch !== null && smoothPinch !== null) {
        const rawDz = smoothPinch - prevPinch;
        deltaZoom = Math.abs(rawDz) < ZOOM_DEADZONE ? 0 : rawDz;
      }
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;
    }

    return {
      state: confirmedState,
      pendingState,
      debounceProgress,
      deltaX,
      deltaY,
      deltaZoom,
      anchor: smoothAnchor ? { x: smoothAnchor.x, y: smoothAnchor.y } : { x: 0.5, y: 0.5 },
      pinchRatio: smoothPinch ?? 0
    };
  }

  return {
    update,
    reset
  };
}
