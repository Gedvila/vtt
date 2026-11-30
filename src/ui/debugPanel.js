import GUI from 'lil-gui';
import {
  GRID_SIZE_MAX,
  GRID_SIZE_MIN,
  appState,
  setGridSize,
  stateEvents,
  updatePdiConfig,
  updateVisionConfig
} from '../state.js';

/**
 * Painel recolhível de ajustes avançados no canto superior direito (3 pastas):
 * 1. Aprimoramento da Câmera (opera nos bastidores por padrão)
 * 2. Controle por Gestos (suavização, confirmação, intervalo e sensibilidades)
 * 3. Cena e Tabuleiro (tela da câmera, grid, iluminação e telemetria de memória)
 *
 * Inicia fechado para manter a interface limpa ao usuário final.
 */
export function createDebugPanel({ sceneCtx, grid }) {
  const gui = new GUI({
    title: 'Ajustes Avançados',
    width: 280
  });

  gui.domElement.style.position = 'fixed';
  gui.domElement.style.top = '12px';
  gui.domElement.style.right = '12px';
  gui.domElement.style.zIndex = '35';

  // --- Pasta 1: Aprimoramento da Câmera ---
  const imageFolder = gui.addFolder('Aprimoramento da Câmera');
  const pdiProxy = { ...appState.pdiConfig };
  const pdiControllers = {};

  pdiControllers.enabled = imageFolder
    .add(pdiProxy, 'enabled')
    .name('Otimização Automática')
    .onChange((val) => updatePdiConfig({ enabled: val }));

  pdiControllers.displayMode = imageFolder
    .add(pdiProxy, 'displayMode', {
      'Câmera Limpa (Padrão)': 'original',
      'Iluminação Equilibrada': 'equalized',
      'Imagem Suavizada': 'blurred',
      'Somente Contornos': 'edges',
      'Aprimorada + Contornos': 'preprocessed'
    })
    .name('Prévia na Tela')
    .onChange((val) => updatePdiConfig({ displayMode: val }));

  pdiControllers.enableCLAHE = imageFolder
    .add(pdiProxy, 'enableCLAHE')
    .name('Equilibrar Iluminação')
    .onChange((val) => updatePdiConfig({ enableCLAHE: val }));

  pdiControllers.claheClipLimit = imageFolder
    .add(pdiProxy, 'claheClipLimit', 1.0, 6.0, 0.1)
    .name('Força do Contraste')
    .onChange((val) => updatePdiConfig({ claheClipLimit: val }));

  pdiControllers.blurType = imageFolder
    .add(pdiProxy, 'blurType', {
      'Suave (Rápida)': 'gaussian',
      'Preservar Contornos': 'bilateral'
    })
    .name('Redução de Ruído')
    .onChange((val) => updatePdiConfig({ blurType: val }));

  pdiControllers.blurKernel = imageFolder
    .add(pdiProxy, 'blurKernel', {
      Leve: 3,
      Médio: 5,
      Forte: 7,
      Máximo: 9
    })
    .name('Nível de Suavização')
    .onChange((val) => updatePdiConfig({ blurKernel: Number(val) }));

  pdiControllers.enableEdgesOverlay = imageFolder
    .add(pdiProxy, 'enableEdgesOverlay')
    .name('Destacar Contornos')
    .onChange((val) => updatePdiConfig({ enableEdgesOverlay: val }));

  pdiControllers.cannyLow = imageFolder
    .add(pdiProxy, 'cannyLow', 10, 200, 1)
    .name('Detecção Mínima')
    .onChange((val) => updatePdiConfig({ cannyLow: val }));

  pdiControllers.cannyHigh = imageFolder
    .add(pdiProxy, 'cannyHigh', 50, 300, 1)
    .name('Detecção Máxima')
    .onChange((val) => updatePdiConfig({ cannyHigh: val }));

  pdiControllers.morphKernelSize = imageFolder
    .add(pdiProxy, 'morphKernelSize', {
      Fino: 3,
      Médio: 5,
      Grosso: 7
    })
    .name('Espessura do Refino')
    .onChange((val) => updatePdiConfig({ morphKernelSize: Number(val) }));

  pdiControllers.morphOp = imageFolder
    .add(pdiProxy, 'morphOp', {
      'Preencher Falhas': 'close',
      'Limpar Ruídos': 'open'
    })
    .name('Refino de Contornos')
    .onChange((val) => updatePdiConfig({ morphOp: val }));

  imageFolder.close();

  // --- Pasta 2: Controle por Gestos ---
  const gesturesFolder = gui.addFolder('Controle por Gestos');
  const visionProxy = { ...appState.visionConfig };
  const visionControllers = {};

  visionControllers.gesturesEnabled = gesturesFolder
    .add(visionProxy, 'gesturesEnabled')
    .name('Gestos Ativos')
    .onChange((val) => updateVisionConfig({ gesturesEnabled: val }));

  visionControllers.inferenceInterval = gesturesFolder
    .add(visionProxy, 'inferenceInterval', 1, 4, 1)
    .name('Intervalo de Leitura')
    .onChange((val) => updateVisionConfig({ inferenceInterval: Number(val) }));

  visionControllers.emaAlpha = gesturesFolder
    .add(visionProxy, 'emaAlpha', 0.05, 0.8, 0.01)
    .name('Suavização')
    .onChange((val) => updateVisionConfig({ emaAlpha: val }));

  visionControllers.debounceFrames = gesturesFolder
    .add(visionProxy, 'debounceFrames', 1, 15, 1)
    .name('Quadros p/ Confirmar')
    .onChange((val) => updateVisionConfig({ debounceFrames: Number(val) }));

  visionControllers.confidenceThreshold = gesturesFolder
    .add(visionProxy, 'confidenceThreshold', 0.5, 0.98, 0.01)
    .name('Confiança Mínima')
    .onChange((val) => updateVisionConfig({ confidenceThreshold: val }));

  visionControllers.motionLerp = gesturesFolder
    .add(visionProxy, 'motionLerp', 0.08, 1.0, 0.02)
    .name('Amortecimento')
    .onChange((val) => updateVisionConfig({ motionLerp: val }));

  visionControllers.orbitSensitivity = gesturesFolder
    .add(visionProxy, 'orbitSensitivity', 0.5, 12.0, 0.05)
    .name('Sensibilidade Giro')
    .onChange((val) => updateVisionConfig({ orbitSensitivity: val }));

  visionControllers.panSensitivity = gesturesFolder
    .add(visionProxy, 'panSensitivity', 2.0, 35.0, 0.2)
    .name('Sensibilidade Mover')
    .onChange((val) => updateVisionConfig({ panSensitivity: val }));

  visionControllers.zoomSensitivity = gesturesFolder
    .add(visionProxy, 'zoomSensitivity', 4.0, 30.0, 0.2)
    .name('Sensibilidade Zoom')
    .onChange((val) => updateVisionConfig({ zoomSensitivity: val }));

  gesturesFolder.close();

  // --- Pasta 3: Cena e Tabuleiro (+ Telemetria) ---
  const sceneFolder = gui.addFolder('Cena e Tabuleiro');
  const sceneProxy = {
    gridSize: appState.gridSize,
    showGridLines: grid?.textureConfig?.showGridLines ?? true,
    showCoordinates: grid?.textureConfig?.showCoordinates ?? true,
    keyLightIntensity: sceneCtx?.lights?.keyLight?.intensity ?? 1.3,
    visionStatus: appState.runtime.opencvReady ? 'Ativo' : 'Iniciando...',
    handStatus: appState.runtime.tfReady ? 'Ativa' : 'Carregando...',
    classifierMode: appState.runtime.classifierMode === 'mlp' ? 'Calibrado' : 'Padrão',
    tensorCount: appState.runtime.tensorCount
  };

  const gridSizeCtrl = sceneFolder
    .add(sceneProxy, 'gridSize', GRID_SIZE_MIN, GRID_SIZE_MAX, 2)
    .name('Tamanho (N × N)')
    .onChange((val) => setGridSize(val));

  sceneFolder
    .add(sceneProxy, 'showGridLines')
    .name('Linhas do Tabuleiro')
    .onChange((val) => grid?.redrawGridTexture?.({ showGridLines: val }));

  sceneFolder
    .add(sceneProxy, 'showCoordinates')
    .name('Coordenadas do Grid')
    .onChange((val) => grid?.redrawGridTexture?.({ showCoordinates: val }));

  sceneFolder
    .add(sceneProxy, 'keyLightIntensity', 0.2, 2.5, 0.05)
    .name('Brilho da Luz')
    .onChange((val) => {
      if (sceneCtx?.lights?.keyLight) {
        sceneCtx.lights.keyLight.intensity = val;
      }
    });

  const visionStatusCtrl = sceneFolder
    .add(sceneProxy, 'visionStatus')
    .name('Processamento')
    .disable();

  const handStatusCtrl = sceneFolder
    .add(sceneProxy, 'handStatus')
    .name('Leitura de Mão')
    .disable();

  const classifierModeCtrl = sceneFolder
    .add(sceneProxy, 'classifierMode')
    .name('Reconhecimento')
    .disable();

  const tensorCountCtrl = sceneFolder
    .add(sceneProxy, 'tensorCount')
    .name('Memória (Tensores)')
    .disable();

  sceneFolder.close();

  // Mantém o painel recolhido por padrão para não poluir a tela do usuário
  gui.close();

  // --- Sincronização AppState -> Painel ---
  const unsubPdi = stateEvents.on('pdiConfig:change', (nextConfig) => {
    Object.assign(pdiProxy, nextConfig);
    for (const ctrl of Object.values(pdiControllers)) {
      ctrl.updateDisplay();
    }
  });

  const unsubVision = stateEvents.on('visionConfig:change', (nextVision) => {
    Object.assign(visionProxy, nextVision);
    for (const ctrl of Object.values(visionControllers)) {
      ctrl.updateDisplay();
    }
  });

  const unsubGridSize = stateEvents.on('gridSize:change', (nextSize) => {
    sceneProxy.gridSize = nextSize;
    gridSizeCtrl.updateDisplay();
  });

  const unsubRuntime = stateEvents.on('runtime:change', (rt) => {
    sceneProxy.visionStatus = rt.opencvReady ? 'Ativo' : 'Iniciando...';
    sceneProxy.handStatus = rt.tfReady ? 'Ativa' : 'Carregando...';
    sceneProxy.classifierMode = rt.classifierMode === 'mlp' ? 'Calibrado' : 'Padrão';
    sceneProxy.tensorCount = rt.tensorCount;
    visionStatusCtrl.updateDisplay();
    handStatusCtrl.updateDisplay();
    classifierModeCtrl.updateDisplay();
    tensorCountCtrl.updateDisplay();
  });

  function dispose() {
    unsubPdi();
    unsubVision();
    unsubGridSize();
    unsubRuntime();
    gui.destroy();
  }

  return {
    gui,
    folders: {
      pdi: imageFolder,
      gestures: gesturesFolder,
      scene: sceneFolder
    },
    dispose
  };
}
