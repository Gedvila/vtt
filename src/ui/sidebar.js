import {
  GRID_SIZE_MAX,
  GRID_SIZE_MIN,
  RPG_COLORS,
  appState,
  clearBlocksInState,
  getBlockById,
  removeBlockFromState,
  replaceBlocksInState,
  rotateInsertConfig,
  setActiveTool,
  setGridSize,
  setTransformMode,
  stateEvents,
  updateBlockInState,
  updateInsertConfig
} from '../state.js';
import {
  PRIMITIVE_CATALOG,
  PRIMITIVE_LIST,
  computeSupportBaseY,
  getBlockBaseY,
  getBlockLocalWorldDimensions,
  getPrimitiveMetadata,
  hasBlockCollision,
  quantizeWorldDimToHalfCell,
  snapBlockPositionToGrid
} from '../scene/blocks.js';
import {
  downloadMapJson,
  readMapJsonFile
} from '../storage/mapSerializer.js';

function roundTo(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Monta e sincroniza o painel lateral esquerdo (~270px) com as 4 seções da Seção 7:
 * 1. Ferramentas (Inserir, Editar/Escalar, Excluir)
 * 2. Criação (modo Inserir)
 * 3. Propriedades do Bloco Selecionado (modo Editar — sincronizado bidirecionalmente)
 * 4. Mapa e Arquivos (Exportar JSON, Importar JSON, Limpar Mapa)
 */
export function createSidebar(sidebarEl) {
  if (!sidebarEl) {
    throw new Error('Elemento #sidebar não encontrado no DOM.');
  }

  sidebarEl.innerHTML = `
    <header class="sidebar-header">
      <h1>Tabletop 3D</h1>
      <span class="badge-stage">Editor</span>
    </header>

    <!-- Seção 1: Ferramentas -->
    <section class="sidebar-section">
      <h2>1. Ferramentas</h2>
      <div class="tool-grid" id="tool-buttons">
        <button type="button" class="tool-btn" data-tool="insert" title="Inserir blocos no grid (Tecla 1)">
          <span>Inserir</span>
          <kbd>1</kbd>
        </button>
        <button type="button" class="tool-btn" data-tool="edit" title="Selecionar, redimensionar e mover blocos (Tecla 2)">
          <span>Editar</span>
          <kbd>2</kbd>
        </button>
        <button type="button" class="tool-btn tool-btn-danger" data-tool="delete" title="Excluir blocos com um clique (Tecla 3)">
          <span>Excluir</span>
          <kbd>3</kbd>
        </button>
      </div>
    </section>

    <!-- Seção 2: Criação (modo Inserir) -->
    <section class="sidebar-section" id="section-insert">
      <h2>2. Peças para Inserir</h2>
      <div id="primitive-selector" class="primitive-grid"></div>

      <div class="control-group">
        <label class="control-label">Cores Rápidas de RPG</label>
        <div id="insert-color-swatches" class="color-swatches"></div>
        <div class="color-picker-row">
          <input type="color" id="insert-color-input" value="#7a7f87" aria-label="Cor da peça a inserir" />
          <span id="insert-color-hex" class="mono-value">#7a7f87</span>
        </div>
      </div>

      <div class="control-group">
        <div class="rotation-row">
          <button type="button" id="btn-rotate-insert" class="btn-secondary">
            Girar +90° (R)
          </button>
          <span id="insert-rotation-value" class="mono-value">0°</span>
        </div>
      </div>

      <div class="control-group">
        <div class="label-between">
          <label class="control-label" for="insert-elevation-slider">Elevação (No Ar)</label>
          <span id="insert-elevation-value" class="mono-value">Chão / Empilhar</span>
        </div>
        <div class="elevation-row">
          <input type="range" id="insert-elevation-slider" min="0" max="12" step="0.5" value="0" aria-label="Elevação ao inserir no ar" />
          <input type="number" id="insert-elevation-num" min="0" max="12" step="0.5" value="0" aria-label="Valor da elevação ao inserir" />
          <button type="button" id="btn-insert-ground" class="btn-secondary btn-compact" title="Voltar para chão / empilhamento automático">Chão</button>
        </div>
        <span class="elevation-hint">Em 0: clique sobre peças para empilhar. Acima de 0: insere no ar.</span>
      </div>
    </section>

    <!-- Seção 3: Propriedades do Bloco Selecionado (modo Editar) -->
    <section class="sidebar-section" id="section-edit" hidden>
      <h2>3. Peça Selecionada</h2>

      <p id="edit-empty-hint" class="empty-hint">
        Clique em um bloco no tabuleiro para selecioná-lo e ajustar tamanho, posição, giro ou cor.
      </p>

      <div id="edit-controls" class="edit-controls" hidden>
        <div class="selected-meta">
          <strong id="edit-block-type">—</strong>
          <span id="edit-block-pos" class="mono-value">X:0 Y:0 Z:0</span>
        </div>

        <div class="control-group">
          <label class="control-label">Controle na Cena</label>
          <div class="segmented-control">
            <button type="button" class="seg-btn" data-transform-mode="scale">Tamanho</button>
            <button type="button" class="seg-btn" data-transform-mode="translate">Mover</button>
          </div>
        </div>

        <div class="control-group">
          <label class="control-label">Dimensões (células · passo 0.5)</label>

          <div class="axis-row">
            <span class="axis-tag axis-x" title="Largura em células">X</span>
            <input type="range" id="scale-x-slider" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Largura em células" />
            <input type="number" id="scale-x-num" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Valor da Largura em células" />
          </div>

          <div class="axis-row">
            <span class="axis-tag axis-y" title="Altura em células">Y</span>
            <input type="range" id="scale-y-slider" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Altura em células" />
            <input type="number" id="scale-y-num" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Valor da Altura em células" />
          </div>

          <div class="axis-row">
            <span class="axis-tag axis-z" title="Profundidade em células">Z</span>
            <input type="range" id="scale-z-slider" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Profundidade em células" />
            <input type="number" id="scale-z-num" min="0.5" max="8.0" step="0.5" value="1.0" aria-label="Valor da Profundidade em células" />
          </div>
        </div>

        <div class="control-group">
          <div class="label-between">
            <label class="control-label" for="edit-elevation-slider">Elevação (No Ar)</label>
            <span id="edit-elevation-value" class="mono-value">0.0</span>
          </div>
          <div class="elevation-row">
            <input type="range" id="edit-elevation-slider" min="0" max="12" step="0.5" value="0" aria-label="Elevação da peça no ar" />
            <input type="number" id="edit-elevation-num" min="0" max="12" step="0.5" value="0" aria-label="Valor da elevação da peça" />
            <button type="button" id="btn-edit-land" class="btn-secondary btn-compact" title="Pousar no chão ou empilhar sobre a peça abaixo">Pousar</button>
          </div>
        </div>

        <div class="control-group">
          <div class="label-between">
            <label class="control-label" for="edit-rotation-slider">Giro</label>
            <span id="edit-rotation-value" class="mono-value">0°</span>
          </div>
          <div class="rotation-controls">
            <button type="button" id="btn-edit-rot-minus" class="btn-secondary btn-compact">-90°</button>
            <input type="range" id="edit-rotation-slider" min="0" max="360" step="1" value="0" aria-label="Ângulo de giro" />
            <button type="button" id="btn-edit-rot-plus" class="btn-secondary btn-compact">+90°</button>
          </div>
        </div>

        <div class="control-group">
          <label class="control-label">Cor da Peça</label>
          <div id="edit-color-swatches" class="color-swatches"></div>
          <div class="color-picker-row">
            <input type="color" id="edit-color-input" value="#7a7f87" aria-label="Cor da peça selecionada" />
            <span id="edit-color-hex" class="mono-value">#7a7f87</span>
          </div>
        </div>

        <button type="button" id="btn-delete-selected" class="btn-danger">
          Excluir Peça (Del)
        </button>
      </div>
    </section>

    <!-- Dica contextual do modo Excluir -->
    <section class="sidebar-section" id="section-delete" hidden>
      <h2>Modo Excluir</h2>
      <p class="empty-hint">
        Clique sobre qualquer peça no tabuleiro para removê-la imediatamente.
      </p>
    </section>

    <!-- Seção 4: Mapa e Arquivos -->
    <section class="sidebar-section">
      <h2>4. Mapa e Arquivos</h2>

      <div class="control-group">
        <div class="label-between">
          <label class="control-label" for="grid-size-slider">Tamanho do Tabuleiro</label>
          <span id="grid-size-value" class="mono-value">${appState.gridSize} × ${appState.gridSize}</span>
        </div>
        <input
          type="range"
          id="grid-size-slider"
          min="${GRID_SIZE_MIN}"
          max="${GRID_SIZE_MAX}"
          step="2"
          value="${appState.gridSize}"
          aria-label="Tamanho quadrado do tabuleiro"
        />
      </div>

      <div class="file-actions">
        <button type="button" id="btn-export-json" class="btn-secondary">Salvar Mapa</button>
        <button type="button" id="btn-import-json" class="btn-secondary">Abrir Mapa</button>
      </div>
      <input type="file" id="input-import-json" accept=".json,application/json" hidden />
      <button type="button" id="btn-clear-map" class="btn-danger-outline">Limpar Tabuleiro</button>
      <div id="sidebar-feedback" class="feedback-banner" role="status" aria-live="polite" hidden></div>
    </section>

    <footer class="sidebar-footer">
      <div class="status-line">
        <span>Peças no mapa:</span>
        <strong id="block-count" class="mono-value">0</strong>
      </div>
      <div class="status-line">
        <span>Casa do tabuleiro:</span>
        <strong id="hovered-cell" class="mono-value">—</strong>
      </div>
    </footer>
  `;

  // --- Referências DOM ---
  const toolButtons = [...sidebarEl.querySelectorAll('[data-tool]')];
  const sectionInsertEl = sidebarEl.querySelector('#section-insert');
  const sectionEditEl = sidebarEl.querySelector('#section-edit');
  const sectionDeleteEl = sidebarEl.querySelector('#section-delete');

  // Inserção
  const primitiveSelectorEl = sidebarEl.querySelector('#primitive-selector');
  const insertSwatchesEl = sidebarEl.querySelector('#insert-color-swatches');
  const insertColorInputEl = sidebarEl.querySelector('#insert-color-input');
  const insertColorHexEl = sidebarEl.querySelector('#insert-color-hex');
  const rotateInsertBtn = sidebarEl.querySelector('#btn-rotate-insert');
  const insertRotationValEl = sidebarEl.querySelector('#insert-rotation-value');
  const insertElevSliderEl = sidebarEl.querySelector('#insert-elevation-slider');
  const insertElevNumEl = sidebarEl.querySelector('#insert-elevation-num');
  const insertElevValEl = sidebarEl.querySelector('#insert-elevation-value');
  const insertGroundBtn = sidebarEl.querySelector('#btn-insert-ground');

  // Edição
  const editEmptyHintEl = sidebarEl.querySelector('#edit-empty-hint');
  const editControlsEl = sidebarEl.querySelector('#edit-controls');
  const editBlockTypeEl = sidebarEl.querySelector('#edit-block-type');
  const editBlockPosEl = sidebarEl.querySelector('#edit-block-pos');
  const transformModeButtons = [...sidebarEl.querySelectorAll('[data-transform-mode]')];

  const scaleInputs = {
    x: {
      slider: sidebarEl.querySelector('#scale-x-slider'),
      num: sidebarEl.querySelector('#scale-x-num')
    },
    y: {
      slider: sidebarEl.querySelector('#scale-y-slider'),
      num: sidebarEl.querySelector('#scale-y-num')
    },
    z: {
      slider: sidebarEl.querySelector('#scale-z-slider'),
      num: sidebarEl.querySelector('#scale-z-num')
    }
  };

  const editElevSliderEl = sidebarEl.querySelector('#edit-elevation-slider');
  const editElevNumEl = sidebarEl.querySelector('#edit-elevation-num');
  const editElevValEl = sidebarEl.querySelector('#edit-elevation-value');
  const editLandBtn = sidebarEl.querySelector('#btn-edit-land');
  const editRotSliderEl = sidebarEl.querySelector('#edit-rotation-slider');
  const editRotValEl = sidebarEl.querySelector('#edit-rotation-value');
  const editRotMinusBtn = sidebarEl.querySelector('#btn-edit-rot-minus');
  const editRotPlusBtn = sidebarEl.querySelector('#btn-edit-rot-plus');
  const editSwatchesEl = sidebarEl.querySelector('#edit-color-swatches');
  const editColorInputEl = sidebarEl.querySelector('#edit-color-input');
  const editColorHexEl = sidebarEl.querySelector('#edit-color-hex');
  const deleteSelectedBtn = sidebarEl.querySelector('#btn-delete-selected');

  // Arquivos, tabuleiro e rodapé
  const gridSizeSliderEl = sidebarEl.querySelector('#grid-size-slider');
  const gridSizeValEl = sidebarEl.querySelector('#grid-size-value');
  const exportBtn = sidebarEl.querySelector('#btn-export-json');
  const importBtn = sidebarEl.querySelector('#btn-import-json');
  const importFileInput = sidebarEl.querySelector('#input-import-json');
  const clearMapBtn = sidebarEl.querySelector('#btn-clear-map');
  const feedbackEl = sidebarEl.querySelector('#sidebar-feedback');
  const blockCountEl = sidebarEl.querySelector('#block-count');
  const hoveredCellEl = sidebarEl.querySelector('#hovered-cell');

  let feedbackTimerId = null;

  function showFeedback(message, variant = 'info') {
    if (!feedbackEl) return;
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
    }
    feedbackEl.textContent = message;
    feedbackEl.className = `feedback-banner feedback-${variant}`;
    feedbackEl.hidden = false;

    feedbackTimerId = setTimeout(() => {
      feedbackEl.hidden = true;
      feedbackTimerId = null;
    }, 4500);
  }

  function renderColorSwatches(container, onPick) {
    container.innerHTML = '';
    for (const swatch of RPG_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch';
      btn.dataset.color = swatch.hex.toLowerCase();
      btn.title = `${swatch.name} (${swatch.hex})`;
      btn.style.backgroundColor = swatch.hex;
      btn.addEventListener('click', () => onPick(swatch.hex.toLowerCase()));
      container.appendChild(btn);
    }
  }

  // --- Constrói botões dinâmicos ---
  for (const primitive of PRIMITIVE_LIST) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'primitive-btn';
    btn.dataset.type = primitive.id;
    btn.innerHTML = `
      <span>${primitive.label}</span>
      <span class="primitive-dims">${primitive.baseSize.x}×${primitive.baseSize.y}×${primitive.baseSize.z}</span>
    `;
    btn.addEventListener('click', () => updateInsertConfig({ type: primitive.id }));
    primitiveSelectorEl.appendChild(btn);
  }

  renderColorSwatches(insertSwatchesEl, (hex) => {
    updateInsertConfig({ color: hex });
  });

  renderColorSwatches(editSwatchesEl, (hex) => {
    if (!appState.selectedBlockId) return;
    updateBlockInState(appState.selectedBlockId, { color: hex }, 'sidebar');
  });

  // --- Listeners da UI -> AppState ---
  for (const btn of toolButtons) {
    btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
  }

  insertColorInputEl.addEventListener('input', (event) => {
    updateInsertConfig({ color: event.target.value.toLowerCase() });
  });

  rotateInsertBtn.addEventListener('click', () => rotateInsertConfig(90));

  function applyInsertElevationFromUI(rawValue) {
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(Math.max(Math.round(parsed * 2) / 2, 0), 12);
    updateInsertConfig({ elevation: clamped });
  }

  insertElevSliderEl.addEventListener('input', (event) => {
    applyInsertElevationFromUI(event.target.value);
  });

  insertElevNumEl.addEventListener('change', (event) => {
    applyInsertElevationFromUI(event.target.value);
  });

  insertGroundBtn.addEventListener('click', () => {
    updateInsertConfig({ elevation: 0 });
  });

  for (const btn of transformModeButtons) {
    btn.addEventListener('click', () => setTransformMode(btn.dataset.transformMode));
  }

  function applyScaleAxisFromUI(axis, rawValue) {
    const block = getBlockById(appState.selectedBlockId);
    if (!block) return;

    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;

    const meta = getPrimitiveMetadata(block.type);
    const baseDim = meta.baseSize[axis];
    const maxDim = axis === 'y' ? 8.0 : Math.min(8.0, appState.gridSize);
    const currentBaseY = getBlockBaseY(block);

    // Quantiza sempre para múltiplos de 0.5 célula (meia célula ou célula inteira)
    const quantizedWorldDim = quantizeWorldDimToHalfCell(parsed, baseDim, maxDim);
    const nextAxisScale = roundTo(quantizedWorldDim / baseDim, 4);
    const nextScale = { ...block.scale, [axis]: nextAxisScale };

    const snappedPos = snapBlockPositionToGrid({
      type: block.type,
      position: block.position,
      scale: nextScale,
      rotationY: block.rotationY,
      gridSize: appState.gridSize,
      baseY: currentBaseY
    });

    const candidate = {
      id: block.id,
      type: block.type,
      position: snappedPos,
      scale: nextScale,
      rotationY: block.rotationY
    };

    if (hasBlockCollision(candidate, appState.blocks, block.id)) {
      syncSelectedBlockUI();
      showFeedback('Não é possível redimensionar: há outra peça ocupando esse espaço.', 'error');
      return;
    }

    // Sincroniza o par slider/number imediatamente em unidades de célula
    scaleInputs[axis].slider.value = String(quantizedWorldDim);
    scaleInputs[axis].num.value = String(quantizedWorldDim);

    updateBlockInState(
      block.id,
      {
        scale: nextScale,
        position: {
          x: roundTo(snappedPos.x, 3),
          y: roundTo(snappedPos.y, 4),
          z: roundTo(snappedPos.z, 3)
        }
      },
      'sidebar'
    );
  }

  for (const axis of ['x', 'y', 'z']) {
    const { slider, num } = scaleInputs[axis];
    slider.addEventListener('input', (event) => {
      applyScaleAxisFromUI(axis, event.target.value);
    });
    num.addEventListener('change', (event) => {
      applyScaleAxisFromUI(axis, event.target.value);
    });
  }

  function applyEditElevationFromUI(rawValue) {
    const block = getBlockById(appState.selectedBlockId);
    if (!block) return;

    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed)) return;

    const nextBaseY = Math.min(Math.max(Math.round(parsed * 2) / 2, 0), 12);
    const snappedPos = snapBlockPositionToGrid({
      type: block.type,
      position: block.position,
      scale: block.scale,
      rotationY: block.rotationY,
      gridSize: appState.gridSize,
      baseY: nextBaseY
    });

    const candidate = {
      id: block.id,
      type: block.type,
      position: snappedPos,
      scale: block.scale,
      rotationY: block.rotationY
    };

    if (hasBlockCollision(candidate, appState.blocks, block.id)) {
      syncSelectedBlockUI();
      showFeedback('Não é possível mover para esta altura: espaço ocupado.', 'error');
      return;
    }

    updateBlockInState(
      block.id,
      {
        position: {
          x: roundTo(snappedPos.x, 3),
          y: roundTo(snappedPos.y, 4),
          z: roundTo(snappedPos.z, 3)
        }
      },
      'sidebar'
    );
  }

  editElevSliderEl.addEventListener('input', (event) => {
    applyEditElevationFromUI(event.target.value);
  });

  editElevNumEl.addEventListener('change', (event) => {
    applyEditElevationFromUI(event.target.value);
  });

  editLandBtn.addEventListener('click', () => {
    const block = getBlockById(appState.selectedBlockId);
    if (!block) return;

    const currentBaseY = getBlockBaseY(block);
    const supportY = computeSupportBaseY({
      type: block.type,
      position: block.position,
      scale: block.scale,
      rotationY: block.rotationY,
      existingBlocks: appState.blocks,
      ignoreBlockId: block.id,
      maxBaseY: currentBaseY
    });
    applyEditElevationFromUI(supportY);
  });

  function applyRotationFromUI(nextDegrees) {
    const block = getBlockById(appState.selectedBlockId);
    if (!block) return;
    const normalized = ((Math.round(nextDegrees) % 360) + 360) % 360;
    const currentBaseY = getBlockBaseY(block);
    const snappedPos = snapBlockPositionToGrid({
      type: block.type,
      position: block.position,
      scale: block.scale,
      rotationY: normalized,
      gridSize: appState.gridSize,
      baseY: currentBaseY
    });

    const candidate = {
      id: block.id,
      type: block.type,
      position: snappedPos,
      scale: block.scale,
      rotationY: normalized
    };

    if (hasBlockCollision(candidate, appState.blocks, block.id)) {
      syncSelectedBlockUI();
      showFeedback('Sem espaço livre para girar esta peça.', 'error');
      return;
    }

    updateBlockInState(
      block.id,
      {
        rotationY: normalized,
        position: {
          x: roundTo(snappedPos.x, 3),
          y: roundTo(snappedPos.y, 4),
          z: roundTo(snappedPos.z, 3)
        }
      },
      'sidebar'
    );
  }

  editRotSliderEl.addEventListener('input', (event) => {
    const val = Number.parseFloat(event.target.value);
    if (Number.isFinite(val)) {
      applyRotationFromUI(val);
    }
  });

  editRotMinusBtn.addEventListener('click', () => {
    const block = getBlockById(appState.selectedBlockId);
    if (block) applyRotationFromUI(block.rotationY - 90);
  });

  editRotPlusBtn.addEventListener('click', () => {
    const block = getBlockById(appState.selectedBlockId);
    if (block) applyRotationFromUI(block.rotationY + 90);
  });

  editColorInputEl.addEventListener('input', (event) => {
    if (!appState.selectedBlockId) return;
    updateBlockInState(
      appState.selectedBlockId,
      { color: event.target.value.toLowerCase() },
      'sidebar'
    );
  });

  deleteSelectedBtn.addEventListener('click', () => {
    if (appState.selectedBlockId) {
      removeBlockFromState(appState.selectedBlockId);
    }
  });

  // Seção 4 — Tamanho do tabuleiro, Salvar / Abrir / Limpar
  gridSizeSliderEl.addEventListener('input', (event) => {
    setGridSize(Number(event.target.value));
  });

  exportBtn.addEventListener('click', () => {
    const payload = downloadMapJson(appState, 'mapa-rpg-tabletop.json');
    showFeedback(`Mapa salvo (${payload.blocks.length} peças).`, 'success');
  });

  importBtn.addEventListener('click', () => {
    importFileInput.value = '';
    importFileInput.click();
  });

  importFileInput.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const result = await readMapJsonFile(file);
    if (!result.valid) {
      showFeedback(result.error, 'error');
      return;
    }

    if (result.data.grid?.size) {
      setGridSize(result.data.grid.size);
    }
    replaceBlocksInState(result.data.blocks);
    showFeedback(
      `Mapa carregado com sucesso (${result.data.blocks.length} peças).`,
      'success'
    );
  });

  clearMapBtn.addEventListener('click', () => {
    if (appState.blocks.length === 0) {
      showFeedback('O tabuleiro já está vazio.', 'info');
      return;
    }
    const confirmed = window.confirm(
      `Remover todas as ${appState.blocks.length} peças do tabuleiro?`
    );
    if (!confirmed) return;

    clearBlocksInState();
    showFeedback('Tabuleiro limpo.', 'info');
  });

  // --- Funções de sincronização AppState -> UI ---
  function syncToolUI() {
    const tool = appState.activeTool;
    for (const btn of toolButtons) {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    }
    sectionInsertEl.hidden = tool !== 'insert';
    sectionEditEl.hidden = tool !== 'edit';
    sectionDeleteEl.hidden = tool !== 'delete';
  }

  function syncInsertUI() {
    const { type, color, rotationY, elevation = 0 } = appState.insertConfig;
    const normalizedColor = color.toLowerCase();

    for (const btn of primitiveSelectorEl.querySelectorAll('.primitive-btn')) {
      btn.classList.toggle('active', btn.dataset.type === type);
    }
    for (const btn of insertSwatchesEl.querySelectorAll('.color-swatch')) {
      btn.classList.toggle('active', btn.dataset.color === normalizedColor);
    }
    if (insertColorInputEl.value.toLowerCase() !== normalizedColor) {
      insertColorInputEl.value = normalizedColor;
    }
    insertColorHexEl.textContent = normalizedColor;
    insertRotationValEl.textContent = `${Math.round(rotationY)}°`;

    insertElevSliderEl.value = String(elevation);
    if (document.activeElement !== insertElevNumEl) {
      insertElevNumEl.value = String(elevation);
    }
    insertElevValEl.textContent = elevation > 0 ? `Ar: ${elevation.toFixed(1)}` : 'Chão / Empilhar';
    insertGroundBtn.disabled = elevation === 0;
  }

  function syncTransformModeUI() {
    for (const btn of transformModeButtons) {
      btn.classList.toggle('active', btn.dataset.transformMode === appState.transformMode);
    }
  }

  function syncSelectedBlockUI() {
    const block = getBlockById(appState.selectedBlockId);
    if (!block) {
      editEmptyHintEl.hidden = false;
      editControlsEl.hidden = true;
      return;
    }

    editEmptyHintEl.hidden = true;
    editControlsEl.hidden = false;

    const meta = PRIMITIVE_CATALOG[block.type];
    editBlockTypeEl.textContent = meta ? meta.label : block.type;
    editBlockPosEl.textContent = `X:${block.position.x.toFixed(1)} Y:${block.position.y.toFixed(2)} Z:${block.position.z.toFixed(1)}`;

    const dims = getBlockLocalWorldDimensions(block.type, block.scale);
    for (const axis of ['x', 'y', 'z']) {
      const val = roundTo(dims[axis], 2);
      scaleInputs[axis].slider.value = String(val);
      if (document.activeElement !== scaleInputs[axis].num) {
        scaleInputs[axis].num.value = String(val);
      }
    }

    const baseY = roundTo(getBlockBaseY(block), 2);
    editElevSliderEl.value = String(baseY);
    if (document.activeElement !== editElevNumEl) {
      editElevNumEl.value = String(baseY);
    }
    editElevValEl.textContent = baseY > 0 ? `${baseY.toFixed(1)} (Ar/Pilha)` : '0.0 (Chão)';

    const rotDeg = Math.round(((block.rotationY % 360) + 360) % 360);
    editRotSliderEl.value = String(rotDeg);
    editRotValEl.textContent = `${rotDeg}°`;

    const normalizedColor = block.color.toLowerCase();
    for (const btn of editSwatchesEl.querySelectorAll('.color-swatch')) {
      btn.classList.toggle('active', btn.dataset.color === normalizedColor);
    }
    if (editColorInputEl.value.toLowerCase() !== normalizedColor) {
      editColorInputEl.value = normalizedColor;
    }
    editColorHexEl.textContent = normalizedColor;
  }

  function syncBlockCountUI() {
    blockCountEl.textContent = String(appState.blocks.length);
  }

  function syncGridSizeUI() {
    const size = appState.gridSize;
    gridSizeSliderEl.value = String(size);
    gridSizeValEl.textContent = `${size} × ${size}`;
  }

  // --- Assinaturas do EventEmitter ---
  const unsubscribers = [
    stateEvents.on('tool:change', () => {
      syncToolUI();
      syncSelectedBlockUI();
    }),
    stateEvents.on('insertConfig:change', syncInsertUI),
    stateEvents.on('transformMode:change', syncTransformModeUI),
    stateEvents.on('selection:change', syncSelectedBlockUI),
    stateEvents.on('block:update', ({ block }) => {
      if (block.id === appState.selectedBlockId) {
        syncSelectedBlockUI();
      }
    }),
    stateEvents.on('blocks:change', syncBlockCountUI),
    stateEvents.on('gridSize:change', syncGridSizeUI)
  ];

  // Sincronização inicial
  syncToolUI();
  syncInsertUI();
  syncTransformModeUI();
  syncSelectedBlockUI();
  syncBlockCountUI();
  syncGridSizeUI();

  function setHoveredCell(label) {
    hoveredCellEl.textContent = label || '—';
  }

  function dispose() {
    if (feedbackTimerId !== null) {
      clearTimeout(feedbackTimerId);
    }
    for (const unsub of unsubscribers) {
      unsub();
    }
  }

  return {
    setHoveredCell,
    showFeedback,
    dispose
  };
}
