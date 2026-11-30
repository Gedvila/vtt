import {
  GESTURE_CLASSES,
  exportDatasetJson,
  importDatasetJson
} from '../vision/gestureClassifier.js';

const TARGET_PER_HAND = 200;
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

/**
 * Painel recolhível discreto de calibração bilateral de gestos:
 * coleta 200 quadros com a mão esquerda e 200 quadros com a mão direita para cada
 * um dos 4 gestos, treina o modelo no navegador e permite exportar/importar modelo e amostras.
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

  panelEl.hidden = true;
  panelEl.innerHTML = `
    <header class="cal-header">
      <div class="cal-title-group">
        <h2>Calibrar Gestos</h2>
        <span id="cal-mode-badge" class="cal-mode-badge">Modo Padrão</span>
      </div>
      <button type="button" id="btn-cal-close" class="cal-close-btn" title="Fechar calibração">×</button>
    </header>

    <p class="cal-intro">
      Grave <strong>200 quadros da mão esquerda</strong> e <strong>200 quadros da mão direita</strong> para cada postura, variando levemente ângulo e distância.
    </p>

    <div id="cal-classes-list" class="cal-classes-list"></div>

    <div class="cal-train-block">
      <button type="button" id="btn-cal-train" class="btn-primary">
        Treinar Reconhecimento (0 / 1600)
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

    const currentCount = dataset[classId][handId].length;
    const targetCount =
      currentCount < TARGET_PER_HAND
        ? TARGET_PER_HAND
        : currentCount + TARGET_PER_HAND;

    recordingTarget = { classId, handId, targetCount };
    syncRowsUI();
    onCollectingChange?.(true);
  }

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
        <span class="mono-value cal-count" data-total="${info.id}">0 / ${TARGET_PER_HAND * 2}</span>
      </div>
      <div class="cal-hands-grid">
        ${HANDS.map(
          (hand) => `
          <div class="cal-hand-slot" data-slot="${info.id}-${hand.id}">
            <div class="cal-hand-head">
              <span class="cal-hand-label">${hand.shortLabel}</span>
              <span class="mono-value cal-hand-count" data-count="${info.id}-${hand.id}">0/${TARGET_PER_HAND}</span>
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
    let allHandsComplete = true;
    let totalSamples = 0;
    const totalTarget = GESTURE_CLASSES.length * HANDS.length * TARGET_PER_HAND;

    for (const cls of GESTURE_CLASSES) {
      const ref = rowRefs[cls];
      const leftCount = dataset[cls].left.length;
      const rightCount = dataset[cls].right.length;
      const classTotal = leftCount + rightCount;
      totalSamples += classTotal;

      ref.totalEl.textContent = `${classTotal} / ${TARGET_PER_HAND * 2}`;

      for (const hand of HANDS) {
        const count = dataset[cls][hand.id].length;
        if (count < TARGET_PER_HAND) {
          allHandsComplete = false;
        }

        const handRef = ref.hands[hand.id];
        const isRec =
          Boolean(recordingTarget) &&
          recordingTarget.classId === cls &&
          recordingTarget.handId === hand.id;
        const pct = Math.min((count / TARGET_PER_HAND) * 100, 100);

        handRef.countEl.textContent = `${count}/${TARGET_PER_HAND}`;
        handRef.barEl.style.width = `${pct}%`;
        handRef.barEl.classList.toggle('is-complete', count >= TARGET_PER_HAND);
        handRef.slotEl.classList.toggle('is-recording', isRec);
        handRef.recBtn.textContent = isRec ? 'Parar' : count >= TARGET_PER_HAND ? '+200' : 'Gravar';
        handRef.recBtn.classList.toggle('is-recording', isRec);
        handRef.recBtn.disabled = classifier.isTraining();
      }
    }

    trainBtn.disabled = !allHandsComplete || classifier.isTraining();
    trainBtn.textContent = allHandsComplete
      ? `Treinar Reconhecimento (${totalSamples} quadros)`
      : `Treinar Reconhecimento (${totalSamples} / ${totalTarget})`;
    exportDataBtn.disabled = totalSamples === 0 || classifier.isTraining();
    clearDataBtn.disabled = totalSamples === 0 || classifier.isTraining();
    syncModeUI();
  }

  /**
   * Recebe um vetor normalizado de 42 posições capturado da mão no loop principal.
   * Quando uma mão/gesto está gravando, armazena até atingir 200 quadros do lote.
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
    progressWrapEl.hidden = false;
    progressFillEl.style.width = '0%';
    progressTextEl.textContent = 'Iniciando treinamento bilateral...';
    syncRowsUI();

    try {
      const metrics = await classifier.train(dataset, {
        minPerHand: TARGET_PER_HAND,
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
    const payload = exportDatasetJson(dataset, 'gesture-dataset.json');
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
