import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  addBlockToState,
  appState,
  generateBlockId,
  getBlockById,
  removeBlockFromState,
  rotateInsertConfig,
  setActiveTool,
  setSelectedBlockId,
  stateEvents,
  updateBlockInState,
  updateRuntimeState
} from '../state.js';
import {
  createBlockMesh,
  disposeBlockMesh,
  snapBlockPositionToGrid
} from './blocks.js';

const SCALE_MIN = 0.2;
const SCALE_MAX = 8.0;
const CLICK_DRAG_THRESHOLD_PX = 5;

function roundValue(value, decimals = 3) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Gerencia as 3 ferramentas de edição no mouse/teclado (insert, edit, delete),
 * o acoplamento do TransformControls (scale e translate no plano XZ), o BoxHelper
 * de destaque e a sincronização bidirecional com o AppState.
 */
export function createMapEditor({ sceneCtx, grid, onCellHover = null }) {
  const { scene, camera, renderer, orbitControls, blocksGroup } = sceneCtx;
  const domElement = renderer.domElement;

  const blockMeshesById = new Map();
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  let selectedMesh = null;
  let isApplyingStateToMesh = false;
  let pointerDownPos = null;

  // --- TransformControls (compatível com Three.js r169+ via getHelper()) ---
  const transformControls = new TransformControls(camera, domElement);
  transformControls.setSpace('local');
  transformControls.setTranslationSnap(1);
  transformControls.setScaleSnap(0.1);
  const transformGizmo =
    typeof transformControls.getHelper === 'function'
      ? transformControls.getHelper()
      : transformControls;
  transformGizmo.name = 'editor-transform-gizmo';
  scene.add(transformGizmo);

  // --- BoxHelper reutilizável para destacar o bloco selecionado ---
  const selectionBoxHelper = new THREE.BoxHelper(new THREE.Object3D(), 0x60a5fa);
  selectionBoxHelper.name = 'editor-selection-box';
  selectionBoxHelper.visible = false;
  scene.add(selectionBoxHelper);

  function applyTransformMode(mode) {
    if (mode === 'translate') {
      // Modo translate alinhado ao plano XZ do mundo (Y permanece fixo em y = 0)
      transformControls.setMode('translate');
      transformControls.setSpace('world');
      transformControls.showX = true;
      transformControls.showY = false;
      transformControls.showZ = true;
    } else {
      transformControls.setMode('scale');
      transformControls.setSpace('local');
      transformControls.showX = true;
      transformControls.showY = true;
      transformControls.showZ = true;
    }
  }

  applyTransformMode(appState.transformMode);

  // Regra Crítica de Conflito (Seção 3.3):
  // Travar OrbitControls e sinalizar pausa de gestos enquanto o gizmo estiver sendo arrastado.
  transformControls.addEventListener('dragging-changed', (event) => {
    const isDragging = Boolean(event.value);
    orbitControls.enabled = !isDragging;
    updateRuntimeState({ isTransformDragging: isDragging });

    if (isDragging) {
      // Cancela qualquer clique em andamento para evitar desseleção ao soltar o gizmo
      pointerDownPos = null;
    }
  });

  // Sincronização Gizmo 3D -> Mesh -> AppState -> Painel Lateral (sempre preso ao grid)
  transformControls.addEventListener('objectChange', () => {
    if (isApplyingStateToMesh) return;

    const mesh = transformControls.object;
    if (!mesh || !mesh.userData?.blockId) return;

    const blockId = mesh.userData.blockId;
    const type = mesh.userData.type;
    const blockState = getBlockById(blockId);
    const rotationY = blockState?.rotationY ?? THREE.MathUtils.radToDeg(mesh.rotation.y);

    // 1. Limita escala nos 3 eixos ao intervalo fechado [0.2, 8.0]
    const sx = roundValue(THREE.MathUtils.clamp(mesh.scale.x, SCALE_MIN, SCALE_MAX), 2);
    const sy = roundValue(THREE.MathUtils.clamp(mesh.scale.y, SCALE_MIN, SCALE_MAX), 2);
    const sz = roundValue(THREE.MathUtils.clamp(mesh.scale.z, SCALE_MIN, SCALE_MAX), 2);
    mesh.scale.set(sx, sy, sz);

    // 2. Mantém o bloco sempre preso ao grid (X/Z alinhados às células e base em y = 0)
    const snappedPos = snapBlockPositionToGrid({
      type,
      position: mesh.position,
      scale: { x: sx, y: sy, z: sz },
      rotationY,
      gridSize: appState.gridSize
    });
    mesh.position.set(snappedPos.x, snappedPos.y, snappedPos.z);

    // 3. Atualiza o contorno visual do bloco selecionado
    selectionBoxHelper.setFromObject(mesh);

    // 4. Propaga imediatamente ao AppState (source = 'gizmo' evita re-aplicação redundante)
    updateBlockInState(
      blockId,
      {
        position: {
          x: roundValue(snappedPos.x, 3),
          y: roundValue(snappedPos.y, 4),
          z: roundValue(snappedPos.z, 3)
        },
        scale: { x: sx, y: sy, z: sz }
      },
      'gizmo'
    );
  });

  function setMeshHighlight(mesh, highlighted) {
    if (!mesh?.material || !mesh.material.emissive) return;
    if (highlighted) {
      mesh.material.emissive.setHex(0x1d4ed8);
      mesh.material.emissiveIntensity = 0.22;
    } else {
      mesh.material.emissive.setHex(0x000000);
      mesh.material.emissiveIntensity = 0;
    }
  }

  function detachSelectionVisuals() {
    if (selectedMesh) {
      setMeshHighlight(selectedMesh, false);
      selectedMesh = null;
    }
    transformControls.detach();
    selectionBoxHelper.visible = false;
  }

  function attachSelectionVisuals(blockId) {
    detachSelectionVisuals();
    if (!blockId) return;

    const mesh = blockMeshesById.get(blockId);
    if (!mesh) return;

    selectedMesh = mesh;
    setMeshHighlight(mesh, true);
    applyTransformMode(appState.transformMode);
    transformControls.attach(mesh);
    selectionBoxHelper.setFromObject(mesh);
    selectionBoxHelper.visible = true;
  }

  /**
   * Converte coordenadas do mouse em NDC e faz raycasting sobre os blocos do mapa.
   */
  function raycastBlockFromEvent(pointerEvent) {
    const rect = domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    pointerNdc.x = ((pointerEvent.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((pointerEvent.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(blocksGroup.children, false);
    return hits.length > 0 ? hits[0].object : null;
  }

  function updateCursorStyle(pointerEvent) {
    if (transformControls.dragging) {
      domElement.style.cursor = 'grabbing';
      return;
    }

    if (appState.activeTool === 'insert') {
      domElement.style.cursor = 'crosshair';
      return;
    }

    if (pointerEvent) {
      const hoveredBlock = raycastBlockFromEvent(pointerEvent);
      domElement.style.cursor = hoveredBlock ? 'pointer' : 'default';
    } else {
      domElement.style.cursor = 'default';
    }
  }

  // --- Eventos de estado (AppState -> Cena 3D) ---
  const unsubBlockAdd = stateEvents.on('block:add', (blockData) => {
    const mesh = createBlockMesh(blockData);
    blocksGroup.add(mesh);
    blockMeshesById.set(blockData.id, mesh);
  });

  const unsubBlockUpdate = stateEvents.on('block:update', ({ block, source }) => {
    const mesh = blockMeshesById.get(block.id);
    if (!mesh) return;

    if (source !== 'gizmo') {
      isApplyingStateToMesh = true;
      mesh.scale.set(block.scale.x, block.scale.y, block.scale.z);
      mesh.position.set(block.position.x, block.position.y, block.position.z);
      mesh.rotation.y = THREE.MathUtils.degToRad(block.rotationY);
      mesh.material.color.set(block.color);
      isApplyingStateToMesh = false;

      if (appState.selectedBlockId === block.id) {
        selectionBoxHelper.setFromObject(mesh);
      }
    }
  });

  const unsubBlockRemove = stateEvents.on('block:remove', (removedBlock) => {
    const mesh = blockMeshesById.get(removedBlock.id);
    if (mesh) {
      if (selectedMesh === mesh || transformControls.object === mesh) {
        detachSelectionVisuals();
      }
      disposeBlockMesh(mesh, blocksGroup);
      blockMeshesById.delete(removedBlock.id);
    }
  });

  const unsubBlocksReplace = stateEvents.on('blocks:replace', (blocks) => {
    detachSelectionVisuals();
    for (const mesh of blockMeshesById.values()) {
      disposeBlockMesh(mesh, blocksGroup);
    }
    blockMeshesById.clear();

    for (const blockData of blocks) {
      const mesh = createBlockMesh(blockData);
      blocksGroup.add(mesh);
      blockMeshesById.set(blockData.id, mesh);
    }
  });

  const unsubSelection = stateEvents.on('selection:change', (blockId) => {
    attachSelectionVisuals(blockId);
  });

  const unsubTool = stateEvents.on('tool:change', (tool) => {
    const isInsert = tool === 'insert';
    grid.setGhostEnabled(isInsert);
    if (!isInsert) {
      grid.hideGhost();
      onCellHover?.(null);
    }
    if (tool !== 'edit') {
      detachSelectionVisuals();
    }
    updateCursorStyle(null);
  });

  const unsubTransformMode = stateEvents.on('transformMode:change', (mode) => {
    applyTransformMode(mode);
  });

  const unsubInsertConfig = stateEvents.on('insertConfig:change', (config) => {
    grid.setGhostConfig(config);
  });

  // Ao redimensionar o tabuleiro (N x N), re-alinha todos os blocos existentes dentro do novo grid
  const unsubGridSize = stateEvents.on('gridSize:change', (nextGridSize) => {
    for (const block of appState.blocks) {
      const snappedPos = snapBlockPositionToGrid({
        type: block.type,
        position: block.position,
        scale: block.scale,
        rotationY: block.rotationY,
        gridSize: nextGridSize
      });

      const changed =
        Math.abs(snappedPos.x - block.position.x) > 1e-4 ||
        Math.abs(snappedPos.y - block.position.y) > 1e-4 ||
        Math.abs(snappedPos.z - block.position.z) > 1e-4;

      if (changed) {
        updateBlockInState(
          block.id,
          {
            position: {
              x: roundValue(snappedPos.x, 3),
              y: roundValue(snappedPos.y, 4),
              z: roundValue(snappedPos.z, 3)
            }
          },
          'gridResize'
        );
      }
    }
  });

  // --- Eventos de mouse no canvas 3D ---
  function onPointerMove(event) {
    if (appState.activeTool === 'insert') {
      const hit = grid.updateGhostFromEvent(event);
      onCellHover?.(hit ? hit.cell.label : null);
    } else {
      onCellHover?.(null);
    }
    updateCursorStyle(event);
  }

  function onPointerLeave() {
    grid.hideGhost();
    onCellHover?.(null);
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    if (transformControls.dragging || transformControls.axis !== null) {
      pointerDownPos = null;
      return;
    }
    pointerDownPos = { x: event.clientX, y: event.clientY };
  }

  function onPointerUp(event) {
    if (event.button !== 0 || !pointerDownPos) return;

    const movedDistance = Math.hypot(
      event.clientX - pointerDownPos.x,
      event.clientY - pointerDownPos.y
    );
    pointerDownPos = null;

    // Ignora se houve arraste de câmera (OrbitControls) ou gizmo ativo
    if (movedDistance > CLICK_DRAG_THRESHOLD_PX) return;
    if (appState.runtime.isTransformDragging || transformControls.dragging) return;

    if (appState.activeTool === 'insert') {
      const hit = grid.raycastGridFromEvent(event);
      if (!hit) return;

      const { type, color, rotationY } = appState.insertConfig;
      const snappedPos = snapBlockPositionToGrid({
        type,
        position: hit.point,
        scale: { x: 1.0, y: 1.0, z: 1.0 },
        rotationY,
        gridSize: appState.gridSize
      });

      addBlockToState({
        id: generateBlockId(),
        type,
        position: {
          x: roundValue(snappedPos.x, 3),
          y: roundValue(snappedPos.y, 4),
          z: roundValue(snappedPos.z, 3)
        },
        scale: { x: 1.0, y: 1.0, z: 1.0 },
        rotationY,
        color
      });
      return;
    }

    if (appState.activeTool === 'edit') {
      const hitMesh = raycastBlockFromEvent(event);
      if (hitMesh?.userData?.blockId) {
        setSelectedBlockId(hitMesh.userData.blockId);
      } else {
        setSelectedBlockId(null);
      }
      return;
    }

    if (appState.activeTool === 'delete') {
      const hitMesh = raycastBlockFromEvent(event);
      if (hitMesh?.userData?.blockId) {
        removeBlockFromState(hitMesh.userData.blockId);
      }
    }
  }

  // --- Atalhos de teclado do editor (1, 2, 3, R, Delete/Backspace, Escape) ---
  function onKeyDown(event) {
    const tag = event.target?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (event.key === 'Escape') {
      if (appState.selectedBlockId) {
        setSelectedBlockId(null);
      }
      return;
    }

    if (isTyping || event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === '1') {
      setActiveTool('insert');
      return;
    }
    if (event.key === '2') {
      setActiveTool('edit');
      return;
    }
    if (event.key === '3') {
      setActiveTool('delete');
      return;
    }

    if (event.key === 'r' || event.key === 'R') {
      if (appState.activeTool === 'insert') {
        rotateInsertConfig(90);
      } else if (appState.activeTool === 'edit' && appState.selectedBlockId) {
        const selected = getBlockById(appState.selectedBlockId);
        if (selected) {
          const nextRotationY = ((selected.rotationY + 90) % 360 + 360) % 360;
          const snappedPos = snapBlockPositionToGrid({
            type: selected.type,
            position: selected.position,
            scale: selected.scale,
            rotationY: nextRotationY,
            gridSize: appState.gridSize
          });
          updateBlockInState(
            selected.id,
            {
              rotationY: nextRotationY,
              position: {
                x: roundValue(snappedPos.x, 3),
                y: roundValue(snappedPos.y, 4),
                z: roundValue(snappedPos.z, 3)
              }
            },
            'keyboard'
          );
        }
      }
      return;
    }

    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (appState.activeTool === 'edit' && appState.selectedBlockId) {
        event.preventDefault();
        removeBlockFromState(appState.selectedBlockId);
      }
    }
  }

  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerleave', onPointerLeave);
  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointerup', onPointerUp);
  window.addEventListener('keydown', onKeyDown);

  // Sincroniza estado inicial da ferramenta
  grid.setGhostEnabled(appState.activeTool === 'insert');
  updateCursorStyle(null);

  function dispose() {
    domElement.removeEventListener('pointermove', onPointerMove);
    domElement.removeEventListener('pointerleave', onPointerLeave);
    domElement.removeEventListener('pointerdown', onPointerDown);
    domElement.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('keydown', onKeyDown);

    unsubBlockAdd();
    unsubBlockUpdate();
    unsubBlockRemove();
    unsubBlocksReplace();
    unsubSelection();
    unsubTool();
    unsubTransformMode();
    unsubInsertConfig();
    unsubGridSize();

    detachSelectionVisuals();
    scene.remove(transformGizmo);
    transformControls.dispose();

    scene.remove(selectionBoxHelper);
    selectionBoxHelper.dispose();

    for (const mesh of blockMeshesById.values()) {
      disposeBlockMesh(mesh, blocksGroup);
    }
    blockMeshesById.clear();
  }

  return {
    transformControls,
    selectionBoxHelper,
    getBlockMesh: (blockId) => blockMeshesById.get(blockId) || null,
    dispose
  };
}
