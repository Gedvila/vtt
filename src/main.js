import './style.css';
import Stats from 'stats.js';
import {
  appState,
  replaceBlocksInState,
  setGridSize,
  stateEvents,
  updateRuntimeState,
  updateVisionConfig
} from './state.js';
import { createSceneContext } from './scene/scene.js';
import { createGridSystem } from './scene/grid.js';
import { createMapEditor } from './scene/editor.js';
import { applyGestureToCamera } from './scene/cameraController.js';
import { createSidebar } from './ui/sidebar.js';
import { createHud } from './ui/hud.js';
import { createCalibrationPanel } from './ui/calibrationPanel.js';
import { createDebugPanel } from './ui/debugPanel.js';
import {
  loadFromLocalStorage,
  saveToLocalStorage
} from './storage/mapSerializer.js';
import {
  drawMirroredFrame,
  initWebcam,
  stopCapture
} from './capture.js';
import {
  initOpenCV,
  processFrame
} from './vision/opencv.js';
import {
  detectHand,
  disposeHandDetector,
  getTensorCount,
  initHandDetector
} from './vision/model.js';
import {
  createGestureClassifier,
  normalizeLandmarks
} from './vision/gestureClassifier.js';
import { createGestureRecognizer } from './vision/gestures.js';

const VISION_WIDTH = 320;
const VISION_HEIGHT = 240;

/**
 * Desenha um aviso limpo no displayCanvas enquanto não há sinal da câmera,
 * mantendo a prévia e a tela na cena legíveis ao usuário.
 */
function drawMonitorPlaceholder(canvas, title, subtitle) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(59, 130, 246, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(8, 8, w - 16, h - 16);

  ctx.fillStyle = '#e2e8f0';
  ctx.font = '600 15px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, w / 2, h / 2 - 12);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '400 12px Inter, system-ui, sans-serif';
  ctx.fillText(subtitle, w / 2, h / 2 + 14);
}

/**
 * Bootstrap completo (Marcos 1 a 4 + Classificador Neural MLP):
 * - Solicita acesso à webcam imediatamente ao abrir a página
 * - Cena 3D, grid 16x16 dinâmico, editor completo no mouse/teclado e persistência local
 * - Pré-processamento silencioso da câmera em 320x240 alimentando o detector de 1 mão
 * - Normalização geométrica 42D + MLP (com fallback geométrico) + debounce + lerp
 * - Painel recolhível de coleta/treinamento no navegador + controle esférico de câmera
 */
function bootstrap() {
  const canvasContainer = document.getElementById('canvas-container');
  const sidebarEl = document.getElementById('sidebar');
  const hudEl = document.getElementById('hud-container');
  const calibrationPanelEl = document.getElementById('calibration-panel');
  const displayCanvas = document.getElementById('pdi-display-canvas');
  const pipOverlayCanvas = document.getElementById('pip-overlay-canvas');
  const videoEl = document.getElementById('vision-video');

  if (!canvasContainer || !sidebarEl || !hudEl || !calibrationPanelEl || !displayCanvas || !videoEl) {
    throw new Error('Elementos obrigatórios do DOM não encontrados.');
  }

  // 1. Solicita acesso à webcam imediatamente ao carregar a página
  const initialWebcamPromise = initWebcam(videoEl, VISION_WIDTH, VISION_HEIGHT);

  // 2. Monitor de FPS no canto superior esquerdo
  const stats = new Stats();
  stats.showPanel(0);
  stats.dom.style.position = 'fixed';
  stats.dom.style.top = '12px';
  stats.dom.style.left = '12px';
  stats.dom.style.zIndex = '30';
  document.body.appendChild(stats.dom);

  // 3. Cena 3D, iluminação, sombras e OrbitControls
  const sceneCtx = createSceneContext(canvasContainer);
  const { scene, camera, renderer, orbitControls } = sceneCtx;

  // 4. Grid 16x16 com CanvasTexture dinâmica, Raycaster e preview fantasma
  const grid = createGridSystem(scene, camera, renderer, {
    gridSize: appState.gridSize,
    initialInsertConfig: appState.insertConfig
  });

  // 5. Painel lateral e editor 3D
  const sidebar = createSidebar(sidebarEl);
  createMapEditor({
    sceneCtx,
    grid,
    onCellHover: (cellLabel) => sidebar.setHoveredCell(cellLabel),
    onActionBlocked: (message) => sidebar.showFeedback(message, 'error')
  });

  // 6. Restauração automática do último mapa, tamanho do tabuleiro e salvamento contínuo
  const restoredMap = loadFromLocalStorage();
  if (restoredMap) {
    if (restoredMap.grid?.size) {
      setGridSize(restoredMap.grid.size);
      grid.setGridSize(appState.gridSize);
      sceneCtx.updateSceneForGridSize(appState.gridSize);
    }
    if (restoredMap.blocks.length > 0) {
      replaceBlocksInState(restoredMap.blocks);
      sidebar.showFeedback(
        `Último mapa restaurado (${restoredMap.blocks.length} peças).`,
        'info'
      );
    }
  } else {
    sceneCtx.updateSceneForGridSize(appState.gridSize);
  }

  stateEvents.on('gridSize:change', (nextSize) => {
    grid.setGridSize(nextSize);
    sceneCtx.updateSceneForGridSize(nextSize);
    saveToLocalStorage(appState);
  });

  stateEvents.on('blocks:change', () => {
    saveToLocalStorage(appState);
  });

  // 7. Canvases de visão (320x240)
  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = VISION_WIDTH;
  captureCanvas.height = VISION_HEIGHT;
  captureCanvas.getContext('2d', { willReadFrequently: true });

  // Canvas pré-processado nos bastidores (iluminação + suavização) que alimenta o detector de mão
  const pdiOutputCanvas = document.createElement('canvas');
  pdiOutputCanvas.width = VISION_WIDTH;
  pdiOutputCanvas.height = VISION_HEIGHT;
  pdiOutputCanvas.getContext('2d', { willReadFrequently: true });

  displayCanvas.width = VISION_WIDTH;
  displayCanvas.height = VISION_HEIGHT;
  if (pipOverlayCanvas) {
    pipOverlayCanvas.width = VISION_WIDTH;
    pipOverlayCanvas.height = VISION_HEIGHT;
  }

  drawMonitorPlaceholder(
    displayCanvas,
    'Câmera',
    'Aguardando permissão...'
  );

  // 8. Classificador neural MLP, reconhecedor temporal, painel de calibração, HUD e ajustes
  const gestureClassifier = createGestureClassifier();
  const gestureRecognizer = createGestureRecognizer({ classifier: gestureClassifier });
  let pendingGestureFrame = null;

  function resetGesturePipeline() {
    gestureRecognizer.reset();
    pendingGestureFrame = null;
    hud.clearHandOverlay();
    updateRuntimeState({
      currentGesture: 'IDLE',
      pendingGesture: 'IDLE',
      debounceProgress: 0,
      gestureConfidence: 0
    });
  }

  const calibrationPanel = createCalibrationPanel({
    panelEl: calibrationPanelEl,
    classifier: gestureClassifier,
    onClassifierChange: () => {
      resetGesturePipeline();
      updateRuntimeState({
        classifierMode: gestureClassifier.isReady() ? 'mlp' : 'geometric',
        tensorCount: getTensorCount()
      });
    },
    onCollectingChange: () => {
      // Zera referência de movimento ao entrar/sair da coleta para evitar saltos na câmera
      gestureRecognizer.reset();
      pendingGestureFrame = null;
    }
  });

  const hud = createHud({
    hudEl,
    overlayCanvas: pipOverlayCanvas,
    onToggleGestures: (enabled) => {
      if (!enabled) {
        resetGesturePipeline();
      }
    },
    onToggleCalibration: () => {
      calibrationPanel.toggleOpen();
    }
  });

  createDebugPanel({ sceneCtx, grid });

  // Reseta gestos caso sejam desativados pelo painel avançado ou durante arraste de peça
  stateEvents.on('visionConfig:change', (nextVision) => {
    if (!nextVision.gesturesEnabled && !calibrationPanel.isCollecting()) {
      resetGesturePipeline();
    }
  });

  stateEvents.on('runtime:change', (rt) => {
    if (rt.isTransformDragging) {
      gestureRecognizer.reset();
      pendingGestureFrame = null;
    }
  });

  // 9. Status e fallback discreto da prévia da câmera (PiP)
  const pipStatusBadgeEl = document.getElementById('pip-status-badge');
  const pipAlertEl = document.getElementById('pip-alert');
  const pipRetryBarEl = document.getElementById('pip-retry-bar');
  const pipRetryBtn = document.getElementById('btn-pip-retry');

  let lastVideoTime = -1;
  let hasCapturedFrame = false;
  let pdiConfigDirty = false;
  let processedFrameCount = 0;
  let handInferenceInFlight = false;

  function setPipStatus(label, variant) {
    if (!pipStatusBadgeEl) return;
    pipStatusBadgeEl.textContent = label;
    pipStatusBadgeEl.className = `pip-status status-${variant}`;
  }

  function setPipAlert(message) {
    if (!pipAlertEl) return;
    if (!message) {
      pipAlertEl.hidden = true;
      pipAlertEl.textContent = '';
    } else {
      pipAlertEl.textContent = message;
      pipAlertEl.hidden = false;
    }
  }

  function applyWebcamResult(result) {
    if (result.ok) {
      lastVideoTime = -1;
      updateVisionConfig({ webcamAvailable: true });
      setPipAlert(null);
      hud.setNotice(null);
      if (pipRetryBarEl) pipRetryBarEl.hidden = true;
      setPipStatus('Câmera ativa', 'ok');
    } else {
      updateVisionConfig({ webcamAvailable: false });
      resetGesturePipeline();
      setPipStatus('Sem câmera', 'warn');
      setPipAlert(result.error);
      hud.setNotice('Câmera indisponível — usando mouse e teclado normalmente.');
      if (pipRetryBarEl) pipRetryBarEl.hidden = false;
      drawMonitorPlaceholder(
        displayCanvas,
        'Câmera indisponível',
        'Use mouse e teclado normalmente'
      );
    }
  }

  stateEvents.on('pdiConfig:change', () => {
    pdiConfigDirty = true;
  });

  initialWebcamPromise.then(applyWebcamResult);

  pipRetryBtn?.addEventListener('click', () => {
    setPipStatus('Conectando...', 'loading');
    if (pipRetryBarEl) pipRetryBarEl.hidden = true;
    initWebcam(videoEl, VISION_WIDTH, VISION_HEIGHT).then(applyWebcamResult);
  });

  // 10. Inicialização assíncrona do pré-processamento, detector de mão e modelo MLP pré-salvo
  initOpenCV()
    .then(() => {
      updateRuntimeState({ opencvReady: true });
      pdiConfigDirty = true;
    })
    .catch((err) => {
      console.error('[main] Falha ao iniciar processamento de imagem:', err);
      updateRuntimeState({ opencvReady: false });
      setPipAlert('Aprimoramento de imagem indisponível. O editor segue funcionando normalmente.');
    });

  initHandDetector()
    .then(async () => {
      const saved = await gestureClassifier.tryLoadSavedModel();
      calibrationPanel.syncModeUI();
      updateRuntimeState({
        tfReady: true,
        classifierMode: saved.loaded ? 'mlp' : 'geometric',
        tensorCount: getTensorCount()
      });
    })
    .catch((err) => {
      console.error('[main] Falha ao iniciar detecção de gestos:', err);
      updateRuntimeState({ tfReady: false });
      hud.setNotice('Controle por gestos indisponível. O editor segue funcionando via mouse.');
    });

  /**
   * Dispara inferência assíncrona sobre o canvas pré-processado (pdiOutputCanvas)
   * sem travar o loop de renderização 3D, respeitando o throttling configurável.
   */
  function scheduleHandInference(sourceCanvas) {
    const isCollecting = calibrationPanel.isCollecting();
    const isTraining = gestureClassifier.isTraining();

    if (
      handInferenceInFlight ||
      isTraining ||
      !appState.runtime.tfReady ||
      appState.runtime.isTransformDragging ||
      (!appState.visionConfig.gesturesEnabled && !isCollecting)
    ) {
      return;
    }

    const interval = isCollecting
      ? 1
      : Math.max(1, Math.round(appState.visionConfig.inferenceInterval || 2));
    if (processedFrameCount % interval !== 0) {
      return;
    }

    handInferenceInFlight = true;
    detectHand(sourceCanvas)
      .then((keypoints) => {
        if (gestureClassifier.isTraining() || appState.runtime.isTransformDragging) {
          return;
        }

        // Durante coleta de calibração: captura vetor normalizado 42D e pausa câmera 3D
        if (calibrationPanel.isCollecting()) {
          const normalized = normalizeLandmarks(keypoints);
          if (normalized) {
            calibrationPanel.pushNormalizedSample(normalized);
          }
          hud.drawHandOverlay(keypoints, 'IDLE');
          updateRuntimeState({ tensorCount: getTensorCount() });
          return;
        }

        if (!appState.visionConfig.gesturesEnabled) {
          hud.clearHandOverlay();
          return;
        }

        const gestureFrame = gestureRecognizer.update(keypoints, appState.visionConfig);
        pendingGestureFrame = gestureFrame;

        hud.drawHandOverlay(keypoints, gestureFrame.state);

        updateRuntimeState({
          currentGesture: gestureFrame.state,
          pendingGesture: gestureFrame.pendingState,
          debounceProgress: gestureFrame.debounceProgress,
          gestureConfidence: gestureFrame.confidence,
          classifierMode: gestureFrame.classifierMode,
          tensorCount: getTensorCount()
        });
      })
      .finally(() => {
        handInferenceInFlight = false;
      });
  }

  // 11. Loop principal de renderização (renderer.setAnimationLoop)
  renderer.setAnimationLoop(() => {
    stats.begin();

    if (appState.visionConfig.webcamAvailable) {
      const hasNewVideoFrame =
        videoEl.currentTime === 0 || videoEl.currentTime !== lastVideoTime;

      if (appState.runtime.opencvReady) {
        if (hasNewVideoFrame) {
          const drew = drawMirroredFrame(videoEl, captureCanvas);
          if (drew) {
            lastVideoTime = videoEl.currentTime;
            hasCapturedFrame = true;
            pdiConfigDirty = false;
            processedFrameCount += 1;

            const { ok } = processFrame(
              captureCanvas,
              pdiOutputCanvas,
              displayCanvas,
              appState.pdiConfig
            );
            if (ok) {
              scheduleHandInference(pdiOutputCanvas);
            }
          }
        } else if (pdiConfigDirty && hasCapturedFrame) {
          pdiConfigDirty = false;
          processFrame(
            captureCanvas,
            pdiOutputCanvas,
            displayCanvas,
            appState.pdiConfig
          );
        }
      } else if (hasNewVideoFrame) {
        const drew = drawMirroredFrame(videoEl, displayCanvas);
        if (drew) {
          lastVideoTime = videoEl.currentTime;
        }
      }
    }

    // Consome o último GestureFrame uma única vez sincronizado com o frame de renderização
    if (pendingGestureFrame) {
      const frameToApply = pendingGestureFrame;
      pendingGestureFrame = null;
      if (!calibrationPanel.isCollecting() && !gestureClassifier.isTraining()) {
        applyGestureToCamera(frameToApply, camera, orbitControls, appState.visionConfig);
      }
    }

    orbitControls.update();
    renderer.render(scene, camera);
    stats.end();
  });
  // 12. Encerramento gracioso de webcam e recursos de IA ao sair da página
  window.addEventListener('beforeunload', () => {
    stopCapture(videoEl);
    disposeHandDetector();
    gestureClassifier.dispose();
  });
}

bootstrap();
