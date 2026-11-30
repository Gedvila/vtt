import {
  appState,
  stateEvents,
  updateVisionConfig
} from '../state.js';
import {
  GESTURE_CLASSES,
  MIN_TRAINING_FRAMES_PER_HAND,
  exportDatasetJson,
  importDatasetJson
} from '../vision/gestureClassifier.js';

const MAX_TRAINING_FRAMES_PER_HAND = 1000;
const HANDS = [
  { id: 'left', shortLabel: 'Mão Esq.', fullLabel: 'Mão Esquerda' },
  { id: 'right', shortLabel: 'Mão Dir.', fullLabel: 'Mão Direita' }
];

const CLASS_UI_INFO = [
  { id: 'IDLE', label: 'Neutro', hint: 'Mão relaxada ou aberta parcial' },
  { id: 'ORBIT', label: 'Orbitar', hint: 'Punho fechado' },
  { id: 'PAN', label: 'Mover', hint: 'Palma totalmente aberta' },
  { id: 'ZOOM', label: 'Zoom', hint: 'Pinça (polegar + indicador)' }
];

function sanitizeFramesPerHand(raw) {
  const parsed = Math.round(Number(raw));
  if (!Number.isFinite(parsed)) return MIN_TRAINING_FRAMES_PER_HAND;
  return Math.min(Math.max(parsed, MIN_TRAINING_FRAMES_PER_HAND), MAX_TRAINING_FRAMES_PER_HAND);
}

/**
 * Painel recolhível discreto de calibração bilateral de gestos:
 * permite ao usuário definir a quantidade de quadros por mão (mínimo 200),
 * aplicada uniformemente a todas as posturas e treinamentos.
 */
export function createCalibrationPanel({
  panelEl,
  classifier,
  onClassifierChange = null,
  onCollectingChange = null
}) {
  if (!panelEl) {
    throw new Error('Elemento #calibration-panel não encontrado no DOM.');
  }

  const dataset = {
    IDLE: { left: [], right: [] },
    ORBIT: { left: [], right: [] },
    PAN: { left: [], right: [] },
    ZOOM: { left: [], right: [] }
  };

  let isOpen = false;
  let recordingTarget = null; // { classId, handId, targetCount } | null

  function getTargetPerHand() {
    return sanitizeFramesPerHand(appState.visionConfig.trainingFramesPerHand);
  }

  const initialTarget = getTargetPerHand();

  panelEl.hidden = true;
  panelEl.innerHTML = `
    <header class="cal-header">
      <div class="cal-title-group">
        <h2>Calibrar Gestos</h2>
        <span id="cal-mode-badge" class="cal-mode-badge">Modo Padrão</span>
      </div>
      <button type="button" id="btn-cal-close" class="cal-close-btn" title="Fechar calibração">×</button>
    </header>

    <div class="cal-frames-config">
      <label class="control-label" for="cal-frames-input">Quadros por mão (mín. 200)</label>
      <div class="cal-frames-controls">
        <input
          type="number"
          id="cal-frames-input"
          min="${MIN_TRAINING_FRAMES_PER_HAND}"
          max="${MAX_TRAINING_FRAMES_PER_HAND}"
          step="50"
          value="${initialTarget}"
          aria-label="Quantidade de quadros por mão para treinamento"
        />
        <span id="cal-frames-total" class="mono-value">Total: ${initialTarget * 8}</span>
      </div>
    </div>

    <p id="cal-intro-text" class="cal-intro">
      Grave <strong>${initialTarget} quadros da mão esquerda</strong> e <strong>${initialTarget} quadros da mão direita</strong> para cada postura, variando levemente ângulo e distância.
    </p>

    <div id="cal-classes-list" class="cal-classes-list"></div>

    <div class="cal-train-block">
      <button type="button" id="btn-cal-train" class="btn-primary">
        Treinar Reconhecimento (0 / ${initialTarget * 8})
      </button>
      <div id="cal-progress-wrap" class="cal-progress-wrap" hidden>
        <div class="cal-progress-track">
          <div id="cal-progress-fill" class="cal-progress-fill"></div>
        </div>
        <span id="cal-progress-text" class="cal-progress-text">Preparando...</span>
      </div>
    </div>

    <div class="cal-actions-grid">
      <button type="button" id="btn-cal-export-model" class="btn-secondary btn-xs">Exportar Modelo</button>
      <button type="button" id="btn-cal-import-model" class="btn-secondary btn-xs">Carregar Modelo</button>
      <button type="button" id="btn-cal-export-data" class="btn-secondary btn-xs">Exportar Amostras</button>
      <button type="button" id="btn-cal-import-data" class="btn-secondary btn-xs">Importar Amostras</button>
    </div>

    <div class="cal-footer-actions">
      <button type="button" id="btn-cal-clear-data" class="btn-link">Limpar Amostras</button>
      <button type="button" id="btn-cal-reset-model" class="btn-link btn-link-danger">Voltar ao Padrão</button>
    </div>

    <input type="file" id="input-cal-model-files" accept=".json,.bin" multiple hidden />
    <input type="file" id="input-cal-dataset-file" accept=".json,application/json" hidden />

    <div id="cal-feedback" class="feedback-banner" role="status" aria-live="polite" hidden></div>
  `;

  const closeBtn = panelEl.querySelector('#btn-cal-close');
  const modeBadgeEl = panelEl.querySelector('#cal-mode-badge');
  const framesInputEl = panelEl.querySelector('#cal-frames-input');
  const framesTotalEl = panelEl.querySelector('#cal-frames-total');
  const introTextEl = panelEl.querySelector('#cal-intro-text');
  const classesListEl = panelEl.querySelector('#cal-classes-list');
  const trainBtn = panelEl.querySelector('#btn-cal-train');
  const progressWrapEl = panelEl.querySelector('#cal-progress-wrap');
  const progressFillEl = panelEl.querySelector('#cal-progress-fill');
  const progressTextEl = panelEl.querySelector('#cal-progress-text');
  const exportModelBtn = panelEl.querySelector('#btn-cal-export-model');
  const importModelBtn = panelEl.querySelector('#btn-cal-import-model');
  const exportDataBtn = panelEl.querySelector('#btn-cal-export-data');
  const importDataBtn = panelEl.querySelector('#btn-cal-import-data');
  const clearDataBtn = panelEl.querySelector('#btn-cal-clear-data');
  const resetModelBtn = panelEl.querySelector('#btn-cal-reset-model');
  const modelFilesInput = panelEl.querySelector('#input-cal-model-files');
  const datasetFileInput = panelEl.querySelector('#input-cal-dataset-file');
  const feedbackEl = panelEl.querySelector('#cal-feedback');

  const rowRefs = {};
  let feedbackTimerId = null;

  function showFeedback(message, variant = 'info') {
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
    }
    feedbackEl.textContent = message;
    feedbackEl.className = `feedback-banner feedback-${variant}`;
    feedbackEl.hidden = false;
    feedbackTimerId = setTimeout(() => {
      feedbackEl.hidden = true;
      feedbackTimerId = null;
    }, 5000);
  }

  function stopRecording() {
    if (!recordingTarget) return;
    recordingTarget = null;
    syncRowsUI();
    onCollectingChange?.(false);
  }

  function toggleRecording(classId, handId) {
    if (classifier.isTraining()) return;

    if (
      recordingTarget &&
      recordingTarget.classId === classId &&
      recordingTarget.handId === handId
    ) {
      stopRecording();
      return;
    }

    const targetPerHand = getTargetPerHand();
    const currentCount = dataset[classId][handId].length;
    const targetCount =
      currentCount < targetPerHand
        ? targetPerHand
        : currentCount + targetPerHand;

    recordingTarget = { classId, handId, targetCount };
    syncRowsUI();
    onCollectingChange?.(true);
  }

  function applyFramesPerHandFromInput(rawValue) {
    const rawNum = Number(rawValue);
    const sanitized = sanitizeFramesPerHand(rawValue);

    if (Number.isFinite(rawNum) && rawNum < MIN_TRAINING_FRAMES_PER_HAND) {
      showFeedback(
        `O mínimo permitido para treinamento é de ${MIN_TRAINING_FRAMES_PER_HAND} quadros por mão.`,
        'info'
      );
    }

    framesInputEl.value = String(sanitized);
    updateVisionConfig({ trainingFramesPerHand: sanitized });
    syncRowsUI();
  }

  framesInputEl.addEventListener('change', (event) => {
    applyFramesPerHandFromInput(event.target.value);
  });

  // Constrói os 4 cartões de gesto, cada um com gravação separada para Mão Esquerda e Mão Direita
  for (const info of CLASS_UI_INFO) {
    const card = document.createElement('div');
    card.className = 'cal-class-card';
    card.innerHTML = `
      <div class="cal-class-top">
        <div>
          <strong>${info.label}</strong>
          <span class="cal-class-hint"> · ${info.hint}</span>
        </div>
        <span class="mono-value cal-count" data-total="${info.id}">0 / ${initialTarget * 2}</span>
      </div>
      <div class="cal-hands-grid">
        ${HANDS.map(
          (hand) => `
          <div class="cal-hand-slot" data-slot="${info.id}-${hand.id}">
            <div class="cal-hand-head">
              <span class="cal-hand-label">${hand.shortLabel}</span>
              <span class="mono-value cal-hand-count" data-count="${info.id}-${hand.id}">0/${initialTarget}</span>
            </div>
            <div class="cal-mini-bar">
              <div class="cal-mini-fill" data-bar="${info.id}-${hand.id}"></div>
            </div>
            <div class="cal-hand-btns">
              <button type="button" class="cal-rec-btn" data-rec="${info.id}-${hand.id}">Gravar</button>
              <button type="button" class="cal-clear-btn" data-clear="${info.id}-${hand.id}" title="Limpar ${hand.fullLabel} de ${info.label}">×</button>
            </div>
          </div>
        `
        ).join('')}
      </div>
    `;

    rowRefs[info.id] = {
      card,
      totalEl: card.querySelector(`[data-total="${info.id}"]`),
      hands: {}
    };

    for (const hand of HANDS) {
      const key = `${info.id}-${hand.id}`;
      const slotEl = card.querySelector(`[data-slot="${key}"]`);
      const countEl = card.querySelector(`[data-count="${key}"]`);
      const barEl = card.querySelector(`[data-bar="${key}"]`);
      const recBtn = card.querySelector(`[data-rec="${key}"]`);
      const clearBtn = card.querySelector(`[data-clear="${key}"]`);

      recBtn.addEventListener('click', () => toggleRecording(info.id, hand.id));
      clearBtn.addEventListener('click', () => {
        if (
          recordingTarget &&
          recordingTarget.classId === info.id &&
          recordingTarget.handId === hand.id
        ) {
          stopRecording();
        }
        dataset[info.id][hand.id] = [];
        syncRowsUI();
      });

      rowRefs[info.id].hands[hand.id] = { slotEl, countEl, barEl, recBtn };
    }

    classesListEl.appendChild(card);
  }

  function syncModeUI() {
    const hasTrainedModel = classifier.isReady();
    modeBadgeEl.textContent = hasTrainedModel ? 'Modelo Calibrado' : 'Modo Padrão';
    modeBadgeEl.classList.toggle('is-calibrated', hasTrainedModel);
    exportModelBtn.disabled = !hasTrainedModel || classifier.isTraining();
    resetModelBtn.disabled = !hasTrainedModel || classifier.isTraining();
  }

  function syncRowsUI() {
    const targetPerHand = getTargetPerHand();
    const totalTarget = GESTURE_CLASSES.length * HANDS.length * targetPerHand;

    if (document.activeElement !== framesInputEl) {
      framesInputEl.value = String(targetPerHand);
    }
    framesInputEl.disabled = Boolean(recordingTarget) || classifier.isTraining();
    framesTotalEl.textContent = `Total: ${totalTarget}`;
    introTextEl.innerHTML = `Grave <strong>${targetPerHand} quadros da mão esquerda</strong> e <strong>${targetPerHand} quadros da mão direita</strong> para cada postura, variando levemente ângulo e distância.`;

    let allHandsComplete = true;
    let totalCollected = 0;
    let totalEffective = 0;

    for (const cls of GESTURE_CLASSES) {
      const ref = rowRefs[cls];
      const leftCount = dataset[cls].left.length;
      const rightCount = dataset[cls].right.length;
      totalCollected += leftCount + rightCount;

      const effectiveClassTotal =
        Math.min(leftCount, targetPerHand) + Math.min(rightCount, targetPerHand);
      totalEffective += effectiveClassTotal;

      ref.totalEl.textContent = `${effectiveClassTotal} / ${targetPerHand * 2}`;

      for (const hand of HANDS) {
        const count = dataset[cls][hand.id].length;
        if (count < targetPerHand) {
          allHandsComplete = false;
        }

        const handRef = ref.hands[hand.id];
        const isRec =
          Boolean(recordingTarget) &&
          recordingTarget.classId === cls &&
          recordingTarget.handId === hand.id;
        const pct = Math.min((count / targetPerHand) * 100, 100);

        handRef.countEl.textContent = `${count}/${targetPerHand}`;
        handRef.barEl.style.width = `${pct}%`;
        handRef.barEl.classList.toggle('is-complete', count >= targetPerHand);
        handRef.slotEl.classList.toggle('is-recording', isRec);
        handRef.recBtn.textContent = isRec
          ? 'Parar'
          : count >= targetPerHand
            ? `+${targetPerHand}`
            : 'Gravar';
        handRef.recBtn.classList.toggle('is-recording', isRec);
        handRef.recBtn.disabled = classifier.isTraining();
      }
    }

    trainBtn.disabled = !allHandsComplete || classifier.isTraining();
    trainBtn.textContent = allHandsComplete
      ? `Treinar Reconhecimento (${totalTarget} quadros)`
      : `Treinar Reconhecimento (${totalEffective} / ${totalTarget})`;
    exportDataBtn.disabled = totalCollected === 0 || classifier.isTraining();
    clearDataBtn.disabled = totalCollected === 0 || classifier.isTraining();
    syncModeUI();
  }

  /**
   * Recebe um vetor normalizado de 42 posições capturado da mão no loop principal.
   * Quando uma mão/gesto está gravando, armazena até atingir o lote configurado.
   */
  function pushNormalizedSample(normalizedVector) {
    if (!isOpen || !recordingTarget || !normalizedVector) return false;

    const { classId, handId, targetCount } = recordingTarget;
    const list = dataset[classId][handId];
    list.push(new Float32Array(normalizedVector));

    if (list.length >= targetCount) {
      const classInfo = CLASS_UI_INFO.find((item) => item.id === classId);
      const handInfo = HANDS.find((item) => item.id === handId);
      stopRecording();
      showFeedback(
        `Coleta concluída: ${classInfo?.label || ''} (${handInfo?.fullLabel || ''} — ${list.length} quadros).`,
        'success'
      );
    } else {
      syncRowsUI();
    }
    return true;
  }

  // --- Eventos dos botões ---
  closeBtn.addEventListener('click', () => setOpen(false));

  function onWindowKeyDown(event) {
    if (event.key === 'Escape' && isOpen) {
      setOpen(false);
    }
  }
  window.addEventListener('keydown', onWindowKeyDown);

  trainBtn.addEventListener('click', async () => {
    stopRecording();
    const targetPerHand = getTargetPerHand();
    progressWrapEl.hidden = false;
    progressFillEl.style.width = '0%';
    progressTextEl.textContent = 'Iniciando treinamento bilateral...';
    syncRowsUI();

    try {
      const metrics = await classifier.train(dataset, {
        framesPerHand: targetPerHand,
        epochs: 40,
        batchSize: 32,
        onEpochEnd: ({ epoch, totalEpochs, loss, valAccuracy }) => {
          const pct = Math.round((epoch / totalEpochs) * 100);
          progressFillEl.style.width = `${pct}%`;
          progressTextEl.textContent = `Época ${epoch}/${totalEpochs} · Perda: ${loss.toFixed(3)} · Precisão: ${Math.round(valAccuracy * 100)}%`;
        }
      });

      onClassifierChange?.();
      showFeedback(
        `Calibração concluída para ambas as mãos (${metrics.totalSamples} quadros · Precisão ${Math.round(metrics.valAccuracy * 100)}%).`,
        'success'
      );
    } catch (err) {
      showFeedback(
        err instanceof Error ? err.message : 'Falha ao treinar os gestos.',
        'error'
      );
    } finally {
      syncRowsUI();
    }
  });

  exportModelBtn.addEventListener('click', async () => {
    try {
      await classifier.exportModel();
      showFeedback('Arquivos do modelo exportados para download.', 'success');
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Erro ao exportar modelo.', 'error');
    }
  });

  importModelBtn.addEventListener('click', () => {
    modelFilesInput.value = '';
    modelFilesInput.click();
  });

  modelFilesInput.addEventListener('change', async (event) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    try {
      await classifier.loadModelFromFiles(files);
      onClassifierChange?.();
      syncRowsUI();
      showFeedback('Modelo calibrado carregado com sucesso.', 'success');
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Falha ao carregar modelo.', 'error');
    }
  });

  exportDataBtn.addEventListener('click', () => {
    const payload = exportDatasetJson(dataset, 'gesture-dataset.json', getTargetPerHand());
    showFeedback(`Amostras exportadas (${payload.totalSamples} quadros).`, 'success');
  });

  importDataBtn.addEventListener('click', () => {
    datasetFileInput.value = '';
    datasetFileInput.click();
  });

  datasetFileInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      stopRecording();
      const { samples, total } = await importDatasetJson(file);
      for (const cls of GESTURE_CLASSES) {
        dataset[cls].left = samples[cls].left;
        dataset[cls].right = samples[cls].right;
      }
      syncRowsUI();
      showFeedback(`Amostras importadas (${total} quadros).`, 'success');
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Erro ao importar amostras.', 'error');
    }
  });

  clearDataBtn.addEventListener('click', () => {
    stopRecording();
    for (const cls of GESTURE_CLASSES) {
      dataset[cls].left = [];
      dataset[cls].right = [];
    }
    progressWrapEl.hidden = true;
    syncRowsUI();
    showFeedback('Amostras limpas.', 'info');
  });

  resetModelBtn.addEventListener('click', async () => {
    stopRecording();
    await classifier.clearSavedModel();
    progressWrapEl.hidden = true;
    onClassifierChange?.();
    syncRowsUI();
    showFeedback('Voltando ao reconhecimento padrão.', 'info');
  });

  const unsubVision = stateEvents.on('visionConfig:change', () => {
    if (isOpen) {
      syncRowsUI();
    }
  });

  function setOpen(nextOpen) {
    isOpen = Boolean(nextOpen);
    panelEl.hidden = !isOpen;
    if (!isOpen) {
      stopRecording();
    } else {
      syncRowsUI();
    }
  }

  function toggleOpen() {
    setOpen(!isOpen);
  }

  syncRowsUI();

  function dispose() {
    window.removeEventListener('keydown', onWindowKeyDown);
    unsubVision();
    stopRecording();
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
    }
  }

  return {
    setOpen,
    toggleOpen,
    isOpen: () => isOpen,
    isCollecting: () => Boolean(recordingTarget),
    pushNormalizedSample,
    syncModeUI,
    dispose
  };
}
