import './style.css';
import Stats from 'stats.js';
import {
  RPG_COLORS,
  addBlockToState,
  appState,
  generateBlockId,
  rotateInsertConfig,
  stateEvents,
  updateInsertConfig
} from './state.js';
import { createSceneContext } from './scene/scene.js';
import { createGridSystem } from './scene/grid.js';
import {
  PRIMITIVE_LIST,
  computeGroundedY,
  createBlockMesh,
  disposeBlockMesh
} from './scene/blocks.js';

/**
 * Bootstrap do Marco 1:
 * - Cena Three.js (3 luzes, sombras PCFSoft, OrbitControls)
 * - Grid 16x16 com CanvasTexture dinâmica, Raycaster com snap e ghost mesh
 * - Catálogo das 5 primitivas puras com inserção funcional apoiada em y = 0
 * - Monitoramento contínuo de FPS via stats.js
 */
function bootstrap() {
  const canvasContainer = document.getElementById('canvas-container');
  if (!canvasContainer) {
    throw new Error('Container #canvas-container não encontrado no DOM.');
  }

  // 1. Monitor de desempenho (stats.js no canto superior esquerdo)
  const stats = new Stats();
  stats.showPanel(0); // 0 = FPS
  stats.dom.style.position = 'fixed';
  stats.dom.style.top = '12px';
  stats.dom.style.left = '12px';
  stats.dom.style.zIndex = '30';
  document.body.appendChild(stats.dom);

  // 2. Cena 3D, iluminação, sombras e OrbitControls
  const sceneCtx = createSceneContext(canvasContainer);
  const { scene, camera, renderer, orbitControls, blocksGroup } = sceneCtx;

  // 3. Grid 16x16 com CanvasTexture dinâmica, Raycaster e ghost preview
  const grid = createGridSystem(scene, camera, renderer, {
    gridSize: appState.gridSize,
    initialInsertConfig: appState.insertConfig
  });

  // 4. Registro das meshes ativas indexadas por blockId
  const blockMeshesById = new Map();
  const blockCountEl = document.getElementById('block-count');
  const hoveredCellEl = document.getElementById('hovered-cell');

  function updateBlockCounter() {
    if (blockCountEl) {
      blockCountEl.textContent = String(appState.blocks.length);
    }
  }

  stateEvents.on('block:add', (blockData) => {
    const mesh = createBlockMesh(blockData);
    blocksGroup.add(mesh);
    blockMeshesById.set(blockData.id, mesh);
    updateBlockCounter();
  });

  stateEvents.on('block:remove', (removedBlock) => {
    const mesh = blockMeshesById.get(removedBlock.id);
    if (mesh) {
      disposeBlockMesh(mesh, blocksGroup);
      blockMeshesById.delete(removedBlock.id);
    }
    updateBlockCounter();
  });

  stateEvents.on('blocks:replace', (blocks) => {
    for (const mesh of blockMeshesById.values()) {
      disposeBlockMesh(mesh, blocksGroup);
    }
    blockMeshesById.clear();

    for (const blockData of blocks) {
      const mesh = createBlockMesh(blockData);
      blocksGroup.add(mesh);
      blockMeshesById.set(blockData.id, mesh);
    }
    updateBlockCounter();
  });

  stateEvents.on('insertConfig:change', (config) => {
    grid.setGhostConfig(config);
    syncInsertControlsUI();
  });

  // 5. Interação de inserção no grid via mouse (com distinção entre clique e órbita)
  const domElement = renderer.domElement;
  let pointerDownPos = null;
  const CLICK_DRAG_THRESHOLD_PX = 5;

  domElement.addEventListener('pointermove', (event) => {
    const hit = grid.updateGhostFromEvent(event);
    if (hoveredCellEl) {
      hoveredCellEl.textContent = hit ? hit.cell.label : '—';
    }
  });

  domElement.addEventListener('pointerleave', () => {
    grid.hideGhost();
    if (hoveredCellEl) {
      hoveredCellEl.textContent = '—';
    }
  });

  domElement.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    pointerDownPos = { x: event.clientX, y: event.clientY };
  });

  domElement.addEventListener('pointerup', (event) => {
    if (event.button !== 0 || !pointerDownPos) return;

    const dx = event.clientX - pointerDownPos.x;
    const dy = event.clientY - pointerDownPos.y;
    const movedDistance = Math.hypot(dx, dy);
    pointerDownPos = null;

    // Ignora se o usuário estava arrastando o OrbitControls
    if (movedDistance > CLICK_DRAG_THRESHOLD_PX) return;
    if (appState.activeTool !== 'insert') return;

    const hit = grid.raycastGridFromEvent(event);
    if (!hit) return;

    const { type, color, rotationY } = appState.insertConfig;
    const blockData = {
      id: generateBlockId(),
      type,
      position: {
        x: hit.snapped.x,
        y: computeGroundedY(type, 1),
        z: hit.snapped.z
      },
      scale: { x: 1.0, y: 1.0, z: 1.0 },
      rotationY,
      color
    };

    addBlockToState(blockData);
  });

  // 6. Controles mínimos de inserção no painel (substituídos por ui/sidebar.js no Marco 2)
  const primitiveSelectorEl = document.getElementById('primitive-selector');
  const colorSwatchesEl = document.getElementById('color-swatches');
  const colorInputEl = document.getElementById('insert-color-input');
  const colorHexEl = document.getElementById('insert-color-hex');
  const rotateBtnEl = document.getElementById('btn-rotate-insert');
  const rotationValEl = document.getElementById('insert-rotation-value');

  function buildInsertControlsUI() {
    if (primitiveSelectorEl) {
      primitiveSelectorEl.innerHTML = '';
      for (const primitive of PRIMITIVE_LIST) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'primitive-btn';
        btn.dataset.type = primitive.id;
        btn.innerHTML = `
          <span>${primitive.label}</span>
          <span class="primitive-dims">${primitive.baseSize.x}×${primitive.baseSize.y}×${primitive.baseSize.z}</span>
        `;
        btn.addEventListener('click', () => {
          updateInsertConfig({ type: primitive.id });
        });
        primitiveSelectorEl.appendChild(btn);
      }
    }

    if (colorSwatchesEl) {
      colorSwatchesEl.innerHTML = '';
      for (const swatch of RPG_COLORS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'color-swatch';
        btn.dataset.color = swatch.hex;
        btn.title = `${swatch.name} (${swatch.hex})`;
        btn.style.backgroundColor = swatch.hex;
        btn.addEventListener('click', () => {
          updateInsertConfig({ color: swatch.hex });
        });
        colorSwatchesEl.appendChild(btn);
      }
    }

    colorInputEl?.addEventListener('input', (event) => {
      updateInsertConfig({ color: event.target.value.toLowerCase() });
    });

    rotateBtnEl?.addEventListener('click', () => {
      rotateInsertConfig(90);
    });
  }

  function syncInsertControlsUI() {
    const { type, color, rotationY } = appState.insertConfig;

    if (primitiveSelectorEl) {
      for (const btn of primitiveSelectorEl.querySelectorAll('.primitive-btn')) {
        btn.classList.toggle('active', btn.dataset.type === type);
      }
    }

    if (colorSwatchesEl) {
      for (const btn of colorSwatchesEl.querySelectorAll('.color-swatch')) {
        btn.classList.toggle('active', btn.dataset.color === color.toLowerCase());
      }
    }

    if (colorInputEl && colorInputEl.value.toLowerCase() !== color.toLowerCase()) {
      colorInputEl.value = color;
    }
    if (colorHexEl) {
      colorHexEl.textContent = color.toLowerCase();
    }
    if (rotationValEl) {
      rotationValEl.textContent = `${rotationY}°`;
    }
  }

  buildInsertControlsUI();
  syncInsertControlsUI();
  updateBlockCounter();

  // Atalho R para rotacionar o preview em +90 graus no eixo Y
  window.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (event.key === 'r' || event.key === 'R') {
      rotateInsertConfig(90);
    }
  });

  // 7. Loop principal de renderização (renderer.setAnimationLoop)
  renderer.setAnimationLoop(() => {
    stats.begin();
    orbitControls.update();
    renderer.render(scene, camera);
    stats.end();
  });
}

bootstrap();
