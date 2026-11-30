import GUI from 'lil-gui';
import {
  appState,
  stateEvents,
  updatePdiConfig,
  updateVisionConfig
} from '../state.js';

/**
 * Painel recolhível de ajustes avançados no canto superior direito.
 * Começa fechado (recolhido) para manter a interface limpa ao usuário,
 * enquanto o processamento de imagem roda nos bastidores preparando a entrada
 * do reconhecimento de gestos.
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

  // --- Pasta 1: Aprimoramento da Câmera (opera nos bastidores por padrão) ---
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

  // --- Pasta 2: Cena e Tabuleiro ---
  const sceneFolder = gui.addFolder('Cena e Tabuleiro');
  const sceneProxy = {
    show3DPdiMonitor: appState.visionConfig.show3DPdiMonitor,
    showGridLines: grid?.textureConfig?.showGridLines ?? true,
    showCoordinates: grid?.textureConfig?.showCoordinates ?? true,
    keyLightIntensity: sceneCtx?.lights?.keyLight?.intensity ?? 1.3,
    visionStatus: appState.runtime.opencvReady ? 'Ativo' : 'Iniciando...'
  };

  const monitorCtrl = sceneFolder
    .add(sceneProxy, 'show3DPdiMonitor')
    .name('Tela da Câmera na Cena')
    .onChange((val) => {
      updateVisionConfig({ show3DPdiMonitor: val });
      sceneCtx?.setPdiMonitorVisible?.(val);
    });

  sceneFolder
    .add(sceneProxy, 'showGridLines')
    .name('Linhas do Tabuleiro')
    .onChange((val) => grid?.redrawGridTexture?.({ showGridLines: val }));

  sceneFolder
    .add(sceneProxy, 'showCoordinates')
    .name('Coordenadas (A1–P16)')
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
    sceneProxy.show3DPdiMonitor = nextVision.show3DPdiMonitor;
    monitorCtrl.updateDisplay();
  });

  const unsubRuntime = stateEvents.on('runtime:change', (rt) => {
    sceneProxy.visionStatus = rt.opencvReady ? 'Ativo' : 'Iniciando...';
    visionStatusCtrl.updateDisplay();
  });

  function dispose() {
    unsubPdi();
    unsubVision();
    unsubRuntime();
    gui.destroy();
  }

  return {
    gui,
    folders: {
      pdi: imageFolder,
      scene: sceneFolder
    },
    dispose
  };
}
