/**
 * Fonte única de verdade (AppState) e EventEmitter leve (pub/sub).
 * Mantém o contrato fechado da Seção 5.2 do Blueprint, desacoplando
 * os módulos de cena (src/scene), visão (src/vision), persistência e UI.
 */

export const RPG_COLORS = [
  { name: 'Pedra', hex: '#7a7f87' },
  { name: 'Madeira', hex: '#8b5a2b' },
  { name: 'Grama', hex: '#4a7c59' },
  { name: 'Areia', hex: '#d2b48c' },
  { name: 'Água', hex: '#2e86ab' },
  { name: 'Lava', hex: '#d94e2a' },
  { name: 'Ouro', hex: '#d4af37' },
  { name: 'Obsidiana', hex: '#2b2d42' }
];

export const VALID_BLOCK_TYPES = [
  'cube',
  'parallelepiped',
  'rectangle',
  'sphere',
  'arch'
];

export const initialState = {
  activeTool: 'insert',              // 'insert' | 'edit' | 'delete'
  transformMode: 'scale',            // 'scale' | 'translate'
  selectedBlockId: null,             // string | null
  insertConfig: {
    type: 'cube',                    // 'cube' | 'parallelepiped' | 'rectangle' | 'sphere' | 'arch'
    color: '#7a7f87',
    rotationY: 0,                    // graus (0, 90, 180, 270)
    elevation: 0                     // altura da base no ar (0 = chão/empilhar automático; >0 = no ar pela barra lateral)
  },
  gridSize: 16,
  blocks: [],                        // Lista de BlockData conforme schema 5.1

  pdiConfig: {
    enabled: true,
    displayMode: 'original',         // 'original' | 'equalized' | 'blurred' | 'edges' | 'preprocessed'
    enableCLAHE: true,
    claheClipLimit: 2.0,             // 1.0 a 6.0
    blurType: 'gaussian',            // 'gaussian' | 'bilateral'
    blurKernel: 5,                   // ímpar: 3, 5, 7, 9
    enableEdgesOverlay: false,
    cannyLow: 60,                    // 10 a 200
    cannyHigh: 140,                  // 50 a 300
    morphKernelSize: 3,              // ímpar: 3, 5, 7
    morphOp: 'close'                 // 'open' | 'close'
  },

  visionConfig: {
    gesturesEnabled: true,
    webcamAvailable: false,
    inferenceInterval: 2,            // rodar TF.js a cada N frames (1 a 4)
    emaAlpha: 0.28,                  // suavização espacial (0.05 a 0.8)
    debounceFrames: 5,               // frames consecutivos para confirmar troca de estado (4 a 5+)
    confidenceThreshold: 0.85,       // probabilidade mínima da MLP (abaixo disso -> IDLE/NEUTRO)
    motionLerp: 0.35,                // fator de amortecimento (lerp) nos deltas da câmera
    trainingFramesPerHand: 200,      // quantidade de quadros por mão usados em todos os treinamentos (mín. 200)
    orbitSensitivity: 4.05,          // +10% sobre 3.68
    panSensitivity: 15.18,           // +10% sobre 13.8
    zoomSensitivity: 14.4            // -20% sobre 18.0
  },

  runtime: {
    opencvReady: false,
    tfReady: false,
    classifierMode: 'geometric',     // 'geometric' | 'mlp'
    gestureConfidence: 0,            // 0.0 a 1.0
    currentGesture: 'IDLE',          // 'IDLE' | 'ORBIT' | 'PAN' | 'ZOOM'
    pendingGesture: 'IDLE',
    debounceProgress: 0,             // 0.0 a 1.0
    tensorCount: 0,
    isTransformDragging: false
  }
};

function cloneDeep(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Estado global mutável da aplicação (cópia limpa de initialState).
 */
export const appState = cloneDeep(initialState);

/**
 * EventEmitter minimalista (pub/sub) sem dependências externas.
 */
class EventEmitter {
  constructor() {
    this._listeners = new Map();
  }

  on(eventName, handler) {
    if (!this._listeners.has(eventName)) {
      this._listeners.set(eventName, new Set());
    }
    this._listeners.get(eventName).add(handler);
    return () => this.off(eventName, handler);
  }

  off(eventName, handler) {
    const handlers = this._listeners.get(eventName);
    if (!handlers) return;
    handlers.delete(handler);
    if (handlers.size === 0) {
      this._listeners.delete(eventName);
    }
  }

  emit(eventName, payload) {
    const handlers = this._listeners.get(eventName);
    if (!handlers) return;
    for (const handler of handlers) {
      handler(payload);
    }
  }
}

export const stateEvents = new EventEmitter();

/**
 * Gera um identificador único no padrão do schema 5.1: blk_<timestamp>_<4hex>.
 */
export function generateBlockId() {
  const suffix = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, '0');
  return `blk_${Date.now()}_${suffix}`;
}

export function setActiveTool(tool) {
  if (!['insert', 'edit', 'delete'].includes(tool)) return;
  if (appState.activeTool === tool) return;
  appState.activeTool = tool;
  if (tool !== 'edit' && appState.selectedBlockId !== null) {
    appState.selectedBlockId = null;
    stateEvents.emit('selection:change', null);
  }
  stateEvents.emit('tool:change', tool);
}

export function setTransformMode(mode) {
  if (!['scale', 'translate'].includes(mode)) return;
  if (appState.transformMode === mode) return;
  appState.transformMode = mode;
  stateEvents.emit('transformMode:change', mode);
}

export function updateInsertConfig(partial) {
  Object.assign(appState.insertConfig, partial);
  // Normaliza rotationY para [0, 360) e elevation para [0, 12] em passos de 0.5
  appState.insertConfig.rotationY = ((appState.insertConfig.rotationY % 360) + 360) % 360;
  const rawElevation = Number(appState.insertConfig.elevation);
  const clampedElev = Number.isFinite(rawElevation)
    ? Math.min(Math.max(rawElevation, 0), 12)
    : 0;
  appState.insertConfig.elevation = Math.round(clampedElev * 2) / 2;
  stateEvents.emit('insertConfig:change', { ...appState.insertConfig });
}

export function rotateInsertConfig(deltaDegrees = 90) {
  updateInsertConfig({
    rotationY: appState.insertConfig.rotationY + deltaDegrees
  });
}

export function setSelectedBlockId(blockId) {
  if (appState.selectedBlockId === blockId) return;
  appState.selectedBlockId = blockId;
  stateEvents.emit('selection:change', blockId);
}

export function getBlockById(blockId) {
  return appState.blocks.find((block) => block.id === blockId) || null;
}

export function addBlockToState(blockData) {
  appState.blocks.push(blockData);
  stateEvents.emit('block:add', blockData);
  stateEvents.emit('blocks:change', appState.blocks);
  return blockData;
}

export function updateBlockInState(blockId, partial, source = 'state') {
  const block = getBlockById(blockId);
  if (!block) return null;

  if (partial.position) {
    block.position = { ...block.position, ...partial.position };
  }
  if (partial.scale) {
    block.scale = { ...block.scale, ...partial.scale };
  }
  if (typeof partial.rotationY === 'number') {
    block.rotationY = ((partial.rotationY % 360) + 360) % 360;
  }
  if (typeof partial.color === 'string') {
    block.color = partial.color;
  }

  stateEvents.emit('block:update', { block, source });
  stateEvents.emit('blocks:change', appState.blocks);
  return block;
}

export function removeBlockFromState(blockId) {
  const idx = appState.blocks.findIndex((block) => block.id === blockId);
  if (idx === -1) return null;

  const [removed] = appState.blocks.splice(idx, 1);
  if (appState.selectedBlockId === blockId) {
    appState.selectedBlockId = null;
    stateEvents.emit('selection:change', null);
  }
  stateEvents.emit('block:remove', removed);
  stateEvents.emit('blocks:change', appState.blocks);
  return removed;
}

export function replaceBlocksInState(newBlocks) {
  appState.blocks = newBlocks.map((block) => cloneDeep(block));
  appState.selectedBlockId = null;
  stateEvents.emit('selection:change', null);
  stateEvents.emit('blocks:replace', appState.blocks);
  stateEvents.emit('blocks:change', appState.blocks);
}

export function clearBlocksInState() {
  replaceBlocksInState([]);
}

export const GRID_SIZE_MIN = 8;
export const GRID_SIZE_MAX = 32;

/**
 * Normaliza o tamanho do tabuleiro para um inteiro par em [8, 32],
 * mantendo sempre o formato quadrado (N x N) centrado na origem.
 */
export function normalizeGridSize(rawSize) {
  const numeric = Number(rawSize);
  if (!Number.isFinite(numeric)) return 16;
  const clamped = Math.min(Math.max(Math.round(numeric), GRID_SIZE_MIN), GRID_SIZE_MAX);
  return clamped % 2 === 0 ? clamped : Math.min(clamped + 1, GRID_SIZE_MAX);
}

export function setGridSize(rawSize) {
  const nextSize = normalizeGridSize(rawSize);
  if (appState.gridSize === nextSize) return nextSize;
  appState.gridSize = nextSize;
  stateEvents.emit('gridSize:change', nextSize);
  return nextSize;
}

export function updatePdiConfig(partial) {
  Object.assign(appState.pdiConfig, partial);
  stateEvents.emit('pdiConfig:change', { ...appState.pdiConfig });
}

export function updateVisionConfig(partial) {
  Object.assign(appState.visionConfig, partial);
  stateEvents.emit('visionConfig:change', { ...appState.visionConfig });
}

export function updateRuntimeState(partial) {
  Object.assign(appState.runtime, partial);
  stateEvents.emit('runtime:change', { ...appState.runtime });
}
