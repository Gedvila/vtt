/**
 * Classificador geométrico determinístico de 1 mão, máquina de estados com
 * histerese, debounce temporal, suavização exponencial (EMA), deadzone e
 * proteção anti-pico (Seção 6.4).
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

const ANCHOR_DEADZONE = 0.0025;
const ZOOM_DEADZONE = 0.012;

const MAX_ANCHOR_DELTA = 0.12;
const MAX_ZOOM_DELTA = 0.10;

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Razão radial invariante à escala entre ponta (TIP) e articulação (PIP)
 * relativas ao punho (kp[0]). Valores > 1.15 indicam dedo claramente estendido;
 * valores < 1.05 indicam dedo dobrado/recolhido.
 */
function fingerExtensionRatio(kp, tipIdx, pipIdx) {
  const tipDist = dist2D(kp[tipIdx], kp[0]);
  const pipDist = Math.max(dist2D(kp[pipIdx], kp[0]), 1e-5);
  return tipDist / pipDist;
}

/**
 * Classifica a postura bruta de 1 mão com histerese dependente do estado atual
 * para eliminar oscilações entre Punho (ORBIT), Pinça (ZOOM) e Palma (PAN):
 *
 * 1. PAN   (Palma Aberta): 4 dedos estendidos.
 * 2. ORBIT (Punho Fechado): avaliado ANTES do ZOOM quando os 4 dedos estão
 *    claramente recolhidos ao punho, impedindo que o polegar encostado no
 *    indicador durante o punho dispare ZOOM indevidamente.
 * 3. ZOOM  (Pinça Ativa): anelar/mínimo (e médio) dobrados com o indicador
 *    projetado para fora em pinça aberta ou fechada. Histerese mantém ZOOM
 *    estável mesmo quando a pinça encosta ou o dedo médio relaxa levemente.
 * 4. IDLE  (Neutro / Sem mão / Postura ambígua).
 */
function classifyRawPosture(keypoints, currentState) {
  if (!Array.isArray(keypoints) || keypoints.length < 21) {
    return { rawState: 'IDLE', hasHand: false, palmSize: 0, pinchRatio: 0, rawAnchor: null };
  }

  // Referência de escala invariante à distância da câmera: punho (0) até base do dedo médio (9)
  const palmSize = dist2D(keypoints[0], keypoints[9]);
  if (palmSize < MIN_PALM_SIZE) {
    return { rawState: 'IDLE', hasHand: false, palmSize, pinchRatio: 0, rawAnchor: null };
  }

  const indexRatio = fingerExtensionRatio(keypoints, 8, 6);
  const middleRatio = fingerExtensionRatio(keypoints, 12, 10);
  const ringRatio = fingerExtensionRatio(keypoints, 16, 14);
  const pinkyRatio = fingerExtensionRatio(keypoints, 20, 18);

  // Abertura de pinça entre ponta do polegar (4) e ponta do indicador (8), normalizada pela palma
  const pinchRatio = dist2D(keypoints[4], keypoints[8]) / palmSize;

  // Distância da ponta do indicador (8) até sua base MCP (5) normalizada pela palma
  const indexTipToMcpRatio = dist2D(keypoints[8], keypoints[5]) / palmSize;

  // Âncora geométrica estável: ponto médio entre o punho (0) e a base do dedo médio (9)
  const rawAnchor = {
    x: (keypoints[0].x + keypoints[9].x) * 0.5,
    y: (keypoints[0].y + keypoints[9].y) * 0.5
  };

  // 1. Palma Aberta -> PAN (com histerese ao já estar em PAN)
  const panThreshold = currentState === 'PAN' ? 1.07 : 1.15;
  if (
    indexRatio > panThreshold &&
    middleRatio > panThreshold &&
    ringRatio > panThreshold &&
    pinkyRatio > panThreshold
  ) {
    return { rawState: 'PAN', hasHand: true, palmSize, pinchRatio, rawAnchor };
  }

  // 2. Se já está em ZOOM, aplica histerese antes de deixar cair para ORBIT/IDLE:
  //    mantém ZOOM enquanto anelar/mínimo estiverem dobrados, médio não totalmente estendido
  //    e indicador não recolhido em punho fechado.
  if (currentState === 'ZOOM') {
    const stillZoomPosture =
      ringRatio < 1.15 &&
      pinkyRatio < 1.15 &&
      middleRatio < 1.24 &&
      indexRatio > 1.00 &&
      indexTipToMcpRatio > 0.42;

    if (stillZoomPosture) {
      return { rawState: 'ZOOM', hasHand: true, palmSize, pinchRatio, rawAnchor };
    }
  }

  // 3. Punho Fechado -> ORBIT (avaliado antes de entrar em ZOOM para evitar conflito!)
  if (currentState === 'ORBIT') {
    const stillFist =
      indexRatio < 1.12 &&
      middleRatio < 1.12 &&
      ringRatio < 1.12 &&
      pinkyRatio < 1.12;
    if (stillFist) {
      return { rawState: 'ORBIT', hasHand: true, palmSize, pinchRatio, rawAnchor };
    }
  } else {
    const enterFist =
      indexRatio < 1.04 &&
      middleRatio < 1.08 &&
      ringRatio < 1.08 &&
      pinkyRatio < 1.08 &&
      (indexRatio < 1.0 || indexTipToMcpRatio < 0.68);
    if (enterFist) {
      return { rawState: 'ORBIT', hasHand: true, palmSize, pinchRatio, rawAnchor };
    }
  }

  // 4. Pinça Ativa -> ZOOM (médio, anelar e mínimo dobrados; indicador projetado em pinça)
  const otherThreeFolded =
    middleRatio < 1.12 &&
    ringRatio < 1.12 &&
    pinkyRatio < 1.12;

  const indexOpenForPinch = indexRatio > 1.12;
  const indexClosedPinchArc =
    indexRatio > 1.04 &&
    pinchRatio < 0.48 &&
    indexTipToMcpRatio > 0.48;

  if (otherThreeFolded && (indexOpenForPinch || indexClosedPinchArc)) {
    return { rawState: 'ZOOM', hasHand: true, palmSize, pinchRatio, rawAnchor };
  }

  // 5. Postura intermediária / ambígua -> IDLE
  return { rawState: 'IDLE', hasHand: true, palmSize, pinchRatio, rawAnchor };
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
    const emaAlpha = clamp(Number(visionConfig.emaAlpha) || 0.28, 0.05, 0.8);
    const pinchAlpha = clamp(emaAlpha * 0.72, 0.04, 0.6);
    const debounceFrames = Math.max(Math.round(Number(visionConfig.debounceFrames) || 6), 1);

    const { rawState, hasHand, pinchRatio, rawAnchor } = classifyRawPosture(
      keypoints,
      confirmedState
    );

    // 1. Suavização exponencial (EMA) da âncora da palma e da abertura de pinça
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

    // 2. Máquina de estados com debounce temporal
    //    Retorno a IDLE quando a mão sai do quadro usa debounce curto (<= 3 frames)
    //    para interromper o movimento da câmera imediatamente ao abaixar a mão.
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

    // 3. Cálculo de deltas contínuos com proteção anti-salto, deadzone e clamp de pico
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
        deltaX = Math.abs(rawDx) < ANCHOR_DEADZONE
          ? 0
          : clamp(rawDx, -MAX_ANCHOR_DELTA, MAX_ANCHOR_DELTA);
        deltaY = Math.abs(rawDy) < ANCHOR_DEADZONE
          ? 0
          : clamp(rawDy, -MAX_ANCHOR_DELTA, MAX_ANCHOR_DELTA);
      }
      prevAnchor = { x: smoothAnchor.x, y: smoothAnchor.y };
      prevPinch = smoothPinch;
    } else if (confirmedState === 'ZOOM') {
      if (prevPinch !== null && smoothPinch !== null) {
        const rawDz = smoothPinch - prevPinch;
        deltaZoom = Math.abs(rawDz) < ZOOM_DEADZONE
          ? 0
          : clamp(rawDz, -MAX_ZOOM_DELTA, MAX_ZOOM_DELTA);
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
