import GUI from 'lil-gui';
import {
  GRID_SIZE_MAX,
  GRID_SIZE_MIN,
  appState,
  initialState,
  setGridSize,
  stateEvents,
  updatePdiConfig,
  updateVisionConfig
} from '../state.js';

const SENSITIVITY_PREFS_KEY = 'rpg_tabletop_3d_sensitivity_v1';

function loadSensitivityPrefs() {
  try {
    const raw = window.localStorage.getItem(SENSITIVITY_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const next = {};
    if (Number.isFinite(parsed?.orbitSensitivity)) {
      next.orbitSensitivity = Math.min(Math.max(parsed.orbitSensitivity, 0.5), 12.0);
    }
    if (Number.isFinite(parsed?.panSensitivity)) {
      next.panSensitivity = Math.min(Math.max(parsed.panSensitivity, 2.0), 35.0);
    }
    if (Number.isFinite(parsed?.zoomSensitivity)) {
      next.zoomSensitivity = Math.min(Math.max(parsed.zoomSensitivity, 4.0), 30.0);
    }
    return Object.keys(next).length > 0 ? next : null;
  } catch {
    return null;
  }
}

function saveSensitivityPrefs(visionConfig) {
  try {
    window.localStorage.setItem(
      SENSITIVITY_PREFS_KEY,
      JSON.stringify({
        orbitSensitivity: visionConfig.orbitSensitivity,
        panSensitivity: visionConfig.panSensitivity,
        zoomSensitivity: visionConfig.zoomSensitivity
      })
    );
  } catch {
    // Ignora falha caso localStorage esteja indisponível
  }
}

/**
 * Painel lateral direito recolhível (4 abas):
 * 1. Sensibilidade dos Gestos (Orbitar, Mover Mapa e Zoom — com salvamento de preferências)
 * 2. Controle por Gestos (ativação, suavização, confirmação, confiança e amortecimento)
 * 3. Cena e Tabuleiro (tamanho N x N, linhas, coordenadas, luz e telemetria)
 * 4. Aprimoramento da Câmera (opera nos bastidores por padrão)
 */
export function createDebugPanel({ sceneCtx, grid }) {
  // Restaura preferências salvas de sensibilidade do usuário (se existirem)
  const savedPrefs = loadSensitivityPrefs();
  if (savedPrefs) {
    updateVisionConfig(savedPrefs);
  }

  const gui = new GUI({
    title: 'Preferências e Ajustes',
    width: 280
  });

  gui.domElement.style.position = 'fixed';
  gui.domElement.style.top = '12px';
  gui.domElement.style.right = '12px';
  gui.domElement.style.zIndex = '35';

  // --- Aba 1: Sensibilidade dos Gestos (Orbitar, Mover e Zoom) ---
  const sensitivityFolder = gui.addFolder('Sensibilidade dos Gestos');
  const sensitivityProxy = {
    orbitSensitivity: appState.visionConfig.orbitSensitivity,
    panSensitivity: appState.visionConfig.panSensitivity,
    zoomSensitivity: appState.visionConfig.zoomSensitivity,
    resetDefaults: () => {
      const defaults = {
        orbitSensitivity: initialState.visionConfig.orbitSensitivity,
        panSensitivity: initialState.visionConfig.panSensitivity,
        zoomSensitivity: initialState.visionConfig.zoomSensitivity
      };
      updateVisionConfig(defaults);
      saveSensitivityPrefs(appState.visionConfig);
    }
  };

  const sensitivityControllers = {};

  sensitivityControllers.orbitSensitivity = sensitivityFolder
    .add(sensitivityProxy, 'orbitSensitivity', 0.5, 12.0, 0.05)
    .name('Orbitar')
    .onChange((val) => {
      updateVisionConfig({ orbitSensitivity: val });
      saveSensitivityPrefs(appState.visionConfig);
    });

  sensitivityControllers.panSensitivity = sensitivityFolder
    .add(sensitivityProxy, 'panSensitivity', 2.0, 35.0, 0.2)
    .name('Mover Mapa')
    .onChange((val) => {
      updateVisionConfig({ panSensitivity: val });
      saveSensitivityPrefs(appState.visionConfig);
    });

  sensitivityControllers.zoomSensitivity = sensitivityFolder
    .add(sensitivityProxy, 'zoomSensitivity', 4.0, 30.0, 0.2)
    .name('Zoom')
    .onChange((val) => {
      updateVisionConfig({ zoomSensitivity: val });
      saveSensitivityPrefs(appState.visionConfig);
    });

  sensitivityFolder.add(sensitivityProxy, 'resetDefaults').name('Restaurar Padrões');
  sensitivityFolder.open();

  // --- Aba 2: Controle por Gestos ---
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

  gesturesFolder.close();

  // --- Aba 3: Cena e Tabuleiro (+ Telemetria) ---
  const sceneFolder = gui.addFolder('Cena e Tabuleiro');
  const sceneProxy = {
    gridSize: appState.gridSize,
    showGridLines: grid?.textureConfig?.showGridLines ?? false,
    showCoordinates: grid?.textureConfig?.showCoordinates ?? false,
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

  // --- Aba 4: Aprimoramento da Câmera ---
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

  // Mantém o painel principal recolhido por padrão para manter a cena limpa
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
    sensitivityProxy.orbitSensitivity = nextVision.orbitSensitivity;
    sensitivityProxy.panSensitivity = nextVision.panSensitivity;
    sensitivityProxy.zoomSensitivity = nextVision.zoomSensitivity;
    for (const ctrl of Object.values(sensitivityControllers)) {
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
      sensitivity: sensitivityFolder,
      gestures: gesturesFolder,
      scene: sceneFolder,
      pdi: imageFolder
    },
    dispose
  };
}
