import {
  appState,
  stateEvents,
  updateVisionConfig
} from '../state.js';

/**
 * Conexões anatômicas dos 21 landmarks da mão para renderização no overlay PiP.
 */
const HAND_CONNECTIONS = [
  // Polegar
  [0, 1], [1, 2], [2, 3], [3, 4],
  // Indicador
  [0, 5], [5, 6], [6, 7], [7, 8],
  // Médio
  [0, 9], [9, 10], [10, 11], [11, 12],
  // Anelar
  [0, 13], [13, 14], [14, 15], [15, 16],
  // Mínimo
  [0, 17], [17, 18], [18, 19], [19, 20],
  // Arco da palma
  [5, 9], [9, 13], [13, 17]
];

const GESTURE_UI_META = {
  IDLE: { label: 'Aguardando', color: '#38bdf8', badgeClass: 'gesture-idle' },
  ORBIT: { label: 'Orbitar', color: '#60a5fa', badgeClass: 'gesture-orbit' },
  PAN: { label: 'Mover Mapa', color: '#4ade80', badgeClass: 'gesture-pan' },
  ZOOM: { label: 'Zoom', color: '#fbbf24', badgeClass: 'gesture-zoom' }
};

/**
 * Monta o HUD superior central de controle por gestos (botão Pausar/Ativar com atalho G,
 * badge do gesto atual, barra de progresso de confirmação e legenda fixa) e gerencia
 * o desenho dos 21 pontos e conexões da mão sobre o overlay do PiP.
 */
export function createHud({
  hudEl,
  overlayCanvas,
  onToggleGestures = null,
  onToggleCalibration = null
}) {
  if (!hudEl) {
    throw new Error('Elemento #hud-container não encontrado no DOM.');
  }

  hudEl.hidden = false;
  hudEl.innerHTML = `
    <div class="hud-top-row">
      <div class="hud-actions-group">
        <button type="button" id="btn-toggle-gestures" class="hud-toggle-btn" title="Pausar ou ativar câmera por gestos (Tecla G)">
          <span class="hud-dot" id="hud-active-dot"></span>
          <span id="hud-toggle-label">Pausar Gestos</span>
          <kbd>G</kbd>
        </button>

        <button type="button" id="btn-open-calibration" class="hud-cal-btn" title="Calibrar e treinar gestos personalizados">
          Calibrar
        </button>
      </div>

      <div class="hud-status-wrap">
        <span id="hud-gesture-badge" class="hud-badge gesture-idle">Aguardando</span>
        <div class="hud-debounce-track" aria-label="Progresso de confirmação do gesto">
          <div id="hud-debounce-fill" class="hud-debounce-fill"></div>
        </div>
      </div>
    </div>

    <div class="hud-legend">
      Punho: Orbitar &nbsp;|&nbsp; Palma: Mover &nbsp;|&nbsp; Pinça: Zoom
    </div>

    <div id="hud-notice" class="hud-notice" hidden></div>
  `;

  const toggleBtn = hudEl.querySelector('#btn-toggle-gestures');
  const calibrationBtn = hudEl.querySelector('#btn-open-calibration');
  const toggleLabelEl = hudEl.querySelector('#hud-toggle-label');
  const activeDotEl = hudEl.querySelector('#hud-active-dot');
  const gestureBadgeEl = hudEl.querySelector('#hud-gesture-badge');
  const debounceFillEl = hudEl.querySelector('#hud-debounce-fill');
  const noticeEl = hudEl.querySelector('#hud-notice');

  const overlayCtx = overlayCanvas ? overlayCanvas.getContext('2d') : null;

  function toggleGestures() {
    const nextEnabled = !appState.visionConfig.gesturesEnabled;
    updateVisionConfig({ gesturesEnabled: nextEnabled });
    onToggleGestures?.(nextEnabled);
  }

  toggleBtn.addEventListener('click', toggleGestures);
  calibrationBtn?.addEventListener('click', () => onToggleCalibration?.());

  function onKeyDown(event) {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === 'g' || event.key === 'G') {
      toggleGestures();
    }
  }

  window.addEventListener('keydown', onKeyDown);

  function syncHudState() {
    const { gesturesEnabled, webcamAvailable } = appState.visionConfig;
    const {
      tfReady,
      currentGesture,
      pendingGesture,
      debounceProgress,
      isTransformDragging,
      classifierMode,
      gestureConfidence
    } = appState.runtime;

    toggleBtn.classList.toggle('is-paused', !gesturesEnabled);
    activeDotEl.classList.toggle('is-active', gesturesEnabled && webcamAvailable && tfReady);
    toggleLabelEl.textContent = gesturesEnabled ? 'Pausar Gestos' : 'Ativar Gestos';

    if (!webcamAvailable) {
      gestureBadgeEl.textContent = 'Somente Mouse';
      gestureBadgeEl.className = 'hud-badge gesture-muted';
      debounceFillEl.style.width = '0%';
      return;
    }

    if (!gesturesEnabled) {
      gestureBadgeEl.textContent = 'Pausado';
      gestureBadgeEl.className = 'hud-badge gesture-muted';
      debounceFillEl.style.width = '0%';
      return;
    }

    if (!tfReady) {
      gestureBadgeEl.textContent = 'Preparando...';
      gestureBadgeEl.className = 'hud-badge gesture-muted';
      debounceFillEl.style.width = '0%';
      return;
    }

    if (isTransformDragging) {
      gestureBadgeEl.textContent = 'Editando Peça';
      gestureBadgeEl.className = 'hud-badge gesture-muted';
      debounceFillEl.style.width = '0%';
      return;
    }

    const meta = GESTURE_UI_META[currentGesture] || GESTURE_UI_META.IDLE;
    const showConf =
      classifierMode === 'mlp' &&
      currentGesture !== 'IDLE' &&
      gestureConfidence > 0;
    gestureBadgeEl.textContent = showConf
      ? `${meta.label} · ${Math.round(gestureConfidence * 100)}%`
      : meta.label;
    gestureBadgeEl.className = `hud-badge ${meta.badgeClass}`;

    const pct =
      pendingGesture && pendingGesture !== currentGesture
        ? Math.round(Math.min(Math.max(debounceProgress, 0), 1) * 100)
        : 0;
    debounceFillEl.style.width = `${pct}%`;

    const pendingMeta = GESTURE_UI_META[pendingGesture] || meta;
    debounceFillEl.style.backgroundColor = pendingMeta.color;
  }

  function setNotice(message) {
    if (!noticeEl) return;
    if (!message) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
    } else {
      noticeEl.textContent = message;
      noticeEl.hidden = false;
    }
  }

  function clearHandOverlay() {
    if (!overlayCtx || !overlayCanvas) return;
    overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  }

  /**
   * Desenha em tempo real os 21 pontos e conexões anatômicas da mão sobre o PiP.
   */
  function drawHandOverlay(keypoints, gestureState = 'IDLE') {
    if (!overlayCtx || !overlayCanvas) return;

    const w = overlayCanvas.width;
    const h = overlayCanvas.height;
    overlayCtx.clearRect(0, 0, w, h);

    if (!Array.isArray(keypoints) || keypoints.length < 21) {
      return;
    }

    const accent = (GESTURE_UI_META[gestureState] || GESTURE_UI_META.IDLE).color;

    overlayCtx.save();

    // 1. Conexões anatômicas dos dedos e da palma
    overlayCtx.strokeStyle = accent;
    overlayCtx.lineWidth = 2;
    overlayCtx.lineCap = 'round';
    overlayCtx.beginPath();
    for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
      const a = keypoints[startIdx];
      const b = keypoints[endIdx];
      overlayCtx.moveTo(a.x * w, a.y * h);
      overlayCtx.lineTo(b.x * w, b.y * h);
    }
    overlayCtx.stroke();

    // 2. Linha de referência da pinça (polegar 4 <-> indicador 8) quando em modo ZOOM
    if (gestureState === 'ZOOM') {
      const thumbTip = keypoints[4];
      const indexTip = keypoints[8];
      overlayCtx.strokeStyle = '#ffffff';
      overlayCtx.lineWidth = 2;
      overlayCtx.setLineDash([4, 3]);
      overlayCtx.beginPath();
      overlayCtx.moveTo(thumbTip.x * w, thumbTip.y * h);
      overlayCtx.lineTo(indexTip.x * w, indexTip.y * h);
      overlayCtx.stroke();
      overlayCtx.setLineDash([]);
    }

    // 3. Os 21 landmarks (destacando pontas dos dedos e punho)
    for (let i = 0; i < keypoints.length; i += 1) {
      const pt = keypoints[i];
      const x = pt.x * w;
      const y = pt.y * h;
      const isTipOrWrist = i === 0 || i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      const radius = isTipOrWrist ? 4.2 : 2.8;

      overlayCtx.beginPath();
      overlayCtx.arc(x, y, radius, 0, Math.PI * 2);
      overlayCtx.fillStyle = isTipOrWrist ? '#ffffff' : accent;
      overlayCtx.fill();
      overlayCtx.lineWidth = 1.4;
      overlayCtx.strokeStyle = '#0f172a';
      overlayCtx.stroke();
    }

    overlayCtx.restore();
  }

  const unsubVision = stateEvents.on('visionConfig:change', syncHudState);
  const unsubRuntime = stateEvents.on('runtime:change', syncHudState);

  syncHudState();

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    unsubVision();
    unsubRuntime();
    clearHandOverlay();
  }

  return {
    drawHandOverlay,
    clearHandOverlay,
    setNotice,
    syncHudState,
    dispose
  };
}
