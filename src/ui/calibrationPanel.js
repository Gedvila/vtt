import {
  GESTURE_CLASSES,
  exportDatasetJson,
  importDatasetJson
} from '../vision/gestureClassifier.js';

const RECOMMENDED_SAMPLES = 150;
const MIN_SAMPLES_PER_CLASS = 15;
const BATCH_CAP_INCREMENT = 150;

const CLASS_UI_INFO = [
  { id: 'IDLE', label: 'Neutro', hint: 'Mão relaxada ou aberta parcial' },
  { id: 'ORBIT', label: 'Orbitar', hint: 'Punho fechado' },
  { id: 'PAN', label: 'Mover', hint: 'Palma totalmente aberta' },
  { id: 'ZOOM', label: 'Zoom', hint: 'Pinça (polegar + indicador)' }
];

/**
 * Painel recolhível discreto de calibração de gestos (coleta de amostras,
 * treinamento no navegador com progresso/perda e exportação/importação de
 * modelo e amostras).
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
    IDLE: [],
    ORBIT: [],
    PAN: [],
    ZOOM: []
  };

  let isOpen = false;
  let recordingClass = null;
  let recordingTargetCount = RECOMMENDED_SAMPLES;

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
      Grave entre <strong>100 e 200 quadros</strong> de cada postura variando levemente o ângulo e a distância da mão.
    </p>

    <div id="cal-classes-list" class="cal-classes-list"></div>

    <div class="cal-train-block">
      <button type="button" id="btn-cal-train" class="btn-primary">
        Treinar Reconhecimento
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
    if (recordingClass === null) return;
    recordingClass = null;
    syncRowsUI();
    onCollectingChange?.(false);
  }

  function toggleRecording(classId) {
    if (classifier.isTraining()) return;

    if (recordingClass === classId) {
      stopRecording();
      return;
    }

    recordingClass = classId;
    const currentCount = dataset[classId].length;
    recordingTargetCount =
      currentCount < RECOMMENDED_SAMPLES
        ? RECOMMENDED_SAMPLES
        : currentCount + BATCH_CAP_INCREMENT;

    syncRowsUI();
    onCollectingChange?.(true);
  }

  // Constrói as 4 linhas de coleta
  for (const info of CLASS_UI_INFO) {
    const row = document.createElement('div');
    row.className = 'cal-class-row';
    row.innerHTML = `
      <div class="cal-class-info">
        <div class="cal-class-top">
          <strong>${info.label}</strong>
          <span class="mono-value cal-count" data-count="${info.id}">0 / ${RECOMMENDED_SAMPLES}</span>
        </div>
        <span class="cal-class-hint">${info.hint}</span>
        <div class="cal-mini-bar">
          <div class="cal-mini-fill" data-bar="${info.id}"></div>
        </div>
      </div>
      <div class="cal-class-btns">
        <button type="button" class="cal-rec-btn" data-rec="${info.id}">Gravar</button>
        <button type="button" class="cal-clear-btn" data-clear="${info.id}" title="Limpar amostras de ${info.label}">×</button>
      </div>
    `;

    const recBtn = row.querySelector(`[data-rec="${info.id}"]`);
    const clearBtn = row.querySelector(`[data-clear="${info.id}"]`);
    const countEl = row.querySelector(`[data-count="${info.id}"]`);
    const barEl = row.querySelector(`[data-bar="${info.id}"]`);

    recBtn.addEventListener('click', () => toggleRecording(info.id));
    clearBtn.addEventListener('click', () => {
      if (recordingClass === info.id) stopRecording();
      dataset[info.id] = [];
      syncRowsUI();
    });

    rowRefs[info.id] = { row, recBtn, countEl, barEl };
    classesListEl.appendChild(row);
  }

  function syncModeUI() {
    const hasTrainedModel = classifier.isReady();
    modeBadgeEl.textContent = hasTrainedModel ? 'Modelo Calibrado' : 'Modo Padrão';
    modeBadgeEl.classList.toggle('is-calibrated', hasTrainedModel);
    exportModelBtn.disabled = !hasTrainedModel || classifier.isTraining();
    resetModelBtn.disabled = !hasTrainedModel || classifier.isTraining();
  }

  function syncRowsUI() {
    let allMeetMinimum = true;
    let totalSamples = 0;

    for (const cls of GESTURE_CLASSES) {
      const count = dataset[cls].length;
      totalSamples += count;
      if (count < MIN_SAMPLES_PER_CLASS) {
        allMeetMinimum = false;
      }

      const ref = rowRefs[cls];
      const isRec = recordingClass === cls;
      const pct = Math.min((count / RECOMMENDED_SAMPLES) * 100, 100);

      ref.countEl.textContent = `${count} / ${RECOMMENDED_SAMPLES}`;
      ref.barEl.style.width = `${pct}%`;
      ref.row.classList.toggle('is-recording', isRec);
      ref.recBtn.textContent = isRec ? 'Parar' : 'Gravar';
      ref.recBtn.classList.toggle('is-recording', isRec);
      ref.recBtn.disabled = classifier.isTraining();
    }

    trainBtn.disabled = !allMeetMinimum || classifier.isTraining();
    exportDataBtn.disabled = totalSamples === 0 || classifier.isTraining();
    clearDataBtn.disabled = totalSamples === 0 || classifier.isTraining();
    syncModeUI();
  }

  /**
   * Recebe um vetor normalizado de 42 posições capturado da mão no loop principal.
   * Quando uma classe está gravando, armazena uma cópia do vetor até atingir o lote.
   */
  function pushNormalizedSample(normalizedVector) {
    if (!isOpen || !recordingClass || !normalizedVector) return false;

    const list = dataset[recordingClass];
    list.push(new Float32Array(normalizedVector));

    if (list.length >= recordingTargetCount) {
      const finishedInfo = CLASS_UI_INFO.find((item) => item.id === recordingClass);
      stopRecording();
      showFeedback(
        `Coleta de "${finishedInfo?.label || ''}" concluída (${list.length} quadros).`,
        'success'
      );
    } else {
      syncRowsUI();
    }
    return true;
  }

  // --- Eventos dos botões ---
  closeBtn.addEventListener('click', () => setOpen(false));

  trainBtn.addEventListener('click', async () => {
    stopRecording();
    progressWrapEl.hidden = false;
    progressFillEl.style.width = '0%';
    progressTextEl.textContent = 'Iniciando treinamento...';
    syncRowsUI();

    try {
      const metrics = await classifier.train(dataset, {
        minPerClass: MIN_SAMPLES_PER_CLASS,
        epochs: 35,
        batchSize: 16,
        onEpochEnd: ({ epoch, totalEpochs, loss, valAccuracy }) => {
          const pct = Math.round((epoch / totalEpochs) * 100);
          progressFillEl.style.width = `${pct}%`;
          progressTextEl.textContent = `Época ${epoch}/${totalEpochs} · Perda: ${loss.toFixed(3)} · Precisão: ${Math.round(valAccuracy * 100)}%`;
        }
      });

      onClassifierChange?.();
      showFeedback(
        `Calibração concluída (${metrics.totalSamples} amostras · Precisão ${Math.round(metrics.valAccuracy * 100)}%).`,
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
        dataset[cls] = samples[cls];
      }
      syncRowsUI();
      showFeedback(`Amostras importadas (${total} quadros). Clique em Treinar.`, 'success');
    } catch (err) {
      showFeedback(err instanceof Error ? err.message : 'Erro ao importar amostras.', 'error');
    }
  });

  clearDataBtn.addEventListener('click', () => {
    stopRecording();
    for (const cls of GESTURE_CLASSES) {
      dataset[cls] = [];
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
    stopRecording();
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
    }
  }

  return {
    setOpen,
    toggleOpen,
    isOpen: () => isOpen,
    isCollecting: () => Boolean(recordingClass),
    pushNormalizedSample,
    syncModeUI,
    dispose
  };
}
