import './style.css';
import Stats from 'stats.js';
import {
  appState,
  replaceBlocksInState,
  stateEvents,
  updateRuntimeState,
  updateVisionConfig
} from './state.js';
import { createSceneContext } from './scene/scene.js';
import { createGridSystem } from './scene/grid.js';
import { createMapEditor } from './scene/editor.js';
import { createSidebar } from './ui/sidebar.js';
import { createDebugPanel } from './ui/debugPanel.js';
import {
  loadFromLocalStorage,
  saveToLocalStorage
} from './storage/mapSerializer.js';
import {
  drawMirroredFrame,
  initWebcam
} from './capture.js';
import {
  initOpenCV,
  processFrame
} from './vision/opencv.js';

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
 * Bootstrap (Marcos 1, 2 e 3):
 * - Solicita acesso à webcam imediatamente ao abrir a aplicação
 * - Cena 3D, grid 16x16 dinâmico, editor no mouse/teclado e persistência de mapas
 * - Pré-processamento silencioso da câmera nos bastidores (pdiOutputCanvas para o Marco 4)
 */
function bootstrap() {
  const canvasContainer = document.getElementById('canvas-container');
  const sidebarEl = document.getElementById('sidebar');
  const displayCanvas = document.getElementById('pdi-display-canvas');
  const videoEl = document.getElementById('vision-video');

  if (!canvasContainer || !sidebarEl || !displayCanvas || !videoEl) {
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
    onCellHover: (cellLabel) => sidebar.setHoveredCell(cellLabel)
  });

  // 6. Restauração automática do último mapa e salvamento contínuo
  const restoredMap = loadFromLocalStorage();
  if (restoredMap && restoredMap.blocks.length > 0) {
    replaceBlocksInState(restoredMap.blocks);
    sidebar.showFeedback(
      `Último mapa restaurado (${restoredMap.blocks.length} peças).`,
      'info'
    );
  }
  stateEvents.on('blocks:change', () => {
    saveToLocalStorage(appState);
  });

  // 7. Canvases de visão (320x240) e tela da câmera na cena 3D
  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = VISION_WIDTH;
  captureCanvas.height = VISION_HEIGHT;
  captureCanvas.getContext('2d', { willReadFrequently: true });

  // Canvas pré-processado nos bastidores (iluminação + suavização) para o Marco 4
  const pdiOutputCanvas = document.createElement('canvas');
  pdiOutputCanvas.width = VISION_WIDTH;
  pdiOutputCanvas.height = VISION_HEIGHT;
  pdiOutputCanvas.getContext('2d', { willReadFrequently: true });

  displayCanvas.width = VISION_WIDTH;
  displayCanvas.height = VISION_HEIGHT;
  drawMonitorPlaceholder(
    displayCanvas,
    'Câmera',
    'Aguardando permissão...'
  );

  sceneCtx.attachPdiMonitor(displayCanvas, appState.visionConfig.show3DPdiMonitor);

  // 8. Painel recolhível de ajustes avançados (inicia fechado)
  createDebugPanel({ sceneCtx, grid });

  // 9. Status e fallback discreto da prévia da câmera (PiP)
  const pipStatusBadgeEl = document.getElementById('pip-status-badge');
  const pipAlertEl = document.getElementById('pip-alert');
  const pipRetryBarEl = document.getElementById('pip-retry-bar');
  const pipRetryBtn = document.getElementById('btn-pip-retry');

  let lastVideoTime = -1;
  let hasCapturedFrame = false;
  let pdiConfigDirty = false;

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
      if (pipRetryBarEl) pipRetryBarEl.hidden = true;
      setPipStatus('Câmera ativa', 'ok');
    } else {
      updateVisionConfig({ webcamAvailable: false });
      setPipStatus('Sem câmera', 'warn');
      setPipAlert(result.error);
      if (pipRetryBarEl) pipRetryBarEl.hidden = false;
      drawMonitorPlaceholder(
        displayCanvas,
        'Câmera indisponível',
        'Use mouse e teclado normalmente'
      );
      sceneCtx.updatePdiMonitorTexture();
    }
  }

  stateEvents.on('pdiConfig:change', () => {
    pdiConfigDirty = true;
  });

  // Trata o resultado da solicitação imediata da webcam feita no início do bootstrap
  initialWebcamPromise.then(applyWebcamResult);

  pipRetryBtn?.addEventListener('click', () => {
    setPipStatus('Conectando...', 'loading');
    if (pipRetryBarEl) pipRetryBarEl.hidden = true;
    initWebcam(videoEl, VISION_WIDTH, VISION_HEIGHT).then(applyWebcamResult);
  });

  // 10. Inicialização assíncrona do processamento de imagem em segundo plano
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

  // 11. Loop principal de renderização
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

            // Processa nos bastidores para pdiOutputCanvas e atualiza displayCanvas
            // (por padrão exibe a câmera limpa em displayCanvas)
            const { ok } = processFrame(
              captureCanvas,
              pdiOutputCanvas,
              displayCanvas,
              appState.pdiConfig
            );
            if (ok) {
              sceneCtx.updatePdiMonitorTexture();
            }
          }
        } else if (pdiConfigDirty && hasCapturedFrame) {
          pdiConfigDirty = false;
          const { ok } = processFrame(
            captureCanvas,
            pdiOutputCanvas,
            displayCanvas,
            appState.pdiConfig
          );
          if (ok) {
            sceneCtx.updatePdiMonitorTexture();
          }
        }
      } else if (hasNewVideoFrame) {
        // Enquanto o processamento inicializa, já exibe a câmera limpa
        const drew = drawMirroredFrame(videoEl, displayCanvas);
        if (drew) {
          lastVideoTime = videoEl.currentTime;
          sceneCtx.updatePdiMonitorTexture();
        }
      }
    }

    orbitControls.update();
    renderer.render(scene, camera);
    stats.end();
  });
}

bootstrap();
