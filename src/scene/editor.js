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
  setGridSize,
  setSelectedBlockId,
  stateEvents,
  updateBlockInState,
  updateRuntimeState
} from '../state.js';
import {
  createBlockMesh,
  disposeBlockMesh,
  findNearestFreeGridPosition,
  getBlockBaseY,
  hasBlockCollision,
  quantizeBlockScale,
  snapBlockPositionToGrid
} from './blocks.js';

const CLICK_DRAG_THRESHOLD_PX = 5;
const SELECTION_COLOR_NORMAL = 0x60a5fa;
const SELECTION_COLOR_BLOCKED = 0xef4444;

function roundValue(value, decimals = 3) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Gerencia as 3 ferramentas de edição no mouse/teclado (insert, edit, delete),
 * o acoplamento do TransformControls (scale e translate no plano XZ), o BoxHelper
 * de destaque e a sincronização bidirecional com o AppState.
 */
export function createMapEditor({
  sceneCtx,
  grid,
  onCellHover = null,
  onActionBlocked = null
}) {
  const { scene, camera, renderer, orbitControls, blocksGroup } = sceneCtx;
  const domElement = renderer.domElement;

  const blockMeshesById = new Map();
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  let selectedMesh = null;
  let isApplyingStateToMesh = false;
  let pointerDownPos = null;
  let lastValidGridSize = appState.gridSize;

  // --- TransformControls (compatível com Three.js r169+ via getHelper()) ---
  const transformControls = new TransformControls(camera, domElement);
  transformControls.setSpace('local');
  transformControls.setTranslationSnap(0.5);
  const transformGizmo =
    typeof transformControls.getHelper === 'function'
      ? transformControls.getHelper()
      : transformControls;
  transformGizmo.name = 'editor-transform-gizmo';
  scene.add(transformGizmo);

  // --- BoxHelper reutilizável para destacar o bloco selecionado ---
  const selectionBoxHelper = new THREE.BoxHelper(new THREE.Object3D(), SELECTION_COLOR_NORMAL);
  selectionBoxHelper.name = 'editor-selection-box';
  selectionBoxHelper.visible = false;
  scene.add(selectionBoxHelper);

  function setSelectionBoxColor(hex) {
    if (selectionBoxHelper.material?.color) {
      selectionBoxHelper.material.color.setHex(hex);
    }
  }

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
    } else {
      setSelectionBoxColor(SELECTION_COLOR_NORMAL);
    }
  });

  // Sincronização Gizmo 3D -> Mesh -> AppState -> Painel Lateral
  // Quantiza dimensões em múltiplos de meia célula (0.5) e impede qualquer colisão/sobreposição.
  transformControls.addEventListener('objectChange', () => {
    if (isApplyingStateToMesh) return;

    const mesh = transformControls.object;
    if (!mesh || !mesh.userData?.blockId) return;

    const blockId = mesh.userData.blockId;
    const type = mesh.userData.type;
    const blockState = getBlockById(blockId);
    if (!blockState) return;

    const rotationY = blockState.rotationY ?? THREE.MathUtils.radToDeg(mesh.rotation.y);
    const currentBaseY = getBlockBaseY(blockState);

    // 1. No modo scale, quantiza dimensões para múltiplos de 0.5 célula (meia ou inteira);
    //    no modo translate, preserva a escala atual sem alteração.
    const nextScale =
      appState.transformMode === 'scale'
        ? quantizeBlockScale(type, mesh.scale, appState.gridSize)
        : { ...blockState.scale };

    // 2. Mantém o bloco sempre preso ao grid e preserva sua elevação baseY atual
    //    (elevação no ar só pode ser alterada pela barra lateral)
    const snappedPos = snapBlockPositionToGrid({
      type,
      position: mesh.position,
      scale: nextScale,
      rotationY,
      gridSize: appState.gridSize,
      baseY: currentBaseY
    });

    // 3. Verifica colisão AABB 3D contra todos os demais blocos
    const candidate = {
      id: blockId,
      type,
      position: snappedPos,
      scale: nextScale,
      rotationY
    };

    if (hasBlockCollision(candidate, appState.blocks, blockId)) {
      // Bloqueia sobreposição revertendo a mesh para a última posição/escala válida
      isApplyingStateToMesh = true;
      mesh.scale.set(blockState.scale.x, blockState.scale.y, blockState.scale.z);
      mesh.position.set(blockState.position.x, blockState.position.y, blockState.position.z);
      isApplyingStateToMesh = false;
      setSelectionBoxColor(SELECTION_COLOR_BLOCKED);
      selectionBoxHelper.setFromObject(mesh);
      return;
    }

    setSelectionBoxColor(SELECTION_COLOR_NORMAL);

    isApplyingStateToMesh = true;
    mesh.scale.set(nextScale.x, nextScale.y, nextScale.z);
    mesh.position.set(snappedPos.x, snappedPos.y, snappedPos.z);
    isApplyingStateToMesh = false;

    // 4. Atualiza o contorno visual do bloco selecionado
    selectionBoxHelper.setFromObject(mesh);

    // 5. Propaga imediatamente ao AppState (source = 'gizmo' evita re-aplicação redundante)
    updateBlockInState(
      blockId,
      {
        position: {
          x: roundValue(snappedPos.x, 3),
          y: roundValue(snappedPos.y, 4),
          z: roundValue(snappedPos.z, 3)
        },
        scale: nextScale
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

  function refreshGhostCollision() {
    const lastHit = grid.getLastHit();
    if (!lastHit || appState.activeTool !== 'insert') {
      grid.setGhostBlocked(false);
      return;
    }

    const { type, rotationY, elevation } = appState.insertConfig;
    const baseY = elevation > 0 ? elevation : (lastHit.baseY ?? 0);
    const snappedPos = snapBlockPositionToGrid({
      type,
      position: lastHit.point,
      scale: { x: 1, y: 1, z: 1 },
      rotationY,
      gridSize: appState.gridSize,
      baseY
    });

    const collides = hasBlockCollision(
      { type, position: snappedPos, scale: { x: 1, y: 1, z: 1 }, rotationY },
      appState.blocks
    );
    grid.setGhostBlocked(collides);
  }

  const unsubInsertConfig = stateEvents.on('insertConfig:change', (config) => {
    grid.setGhostConfig(config);
    refreshGhostCollision();
  });

  // Ao redimensionar o tabuleiro (N x N), acomoda todas as peças dentro do novo grid
  // preservando snap e garantindo ausência total de colisão/sobreposição.
  let isRevertingGridSize = false;
  const unsubGridSize = stateEvents.on('gridSize:change', (nextGridSize) => {
    if (isRevertingGridSize) return;

    const placed = [];
    const updates = [];

    for (const block of appState.blocks) {
      const freePos = findNearestFreeGridPosition(block, placed, nextGridSize);
      if (!freePos) {
        // Não há espaço livre sem colisão para todas as peças: reverte para o tamanho anterior
        isRevertingGridSize = true;
        setGridSize(lastValidGridSize);
        isRevertingGridSize = false;
        onActionBlocked?.(
          'Tabuleiro muito pequeno para acomodar todas as peças sem sobreposição.'
        );
        return;
      }

      const nextBlock = {
        ...block,
        position: {
          x: roundValue(freePos.x, 3),
          y: roundValue(freePos.y, 4),
          z: roundValue(freePos.z, 3)
        }
      };
      placed.push(nextBlock);

      const changed =
        Math.abs(nextBlock.position.x - block.position.x) > 1e-4 ||
        Math.abs(nextBlock.position.y - block.position.y) > 1e-4 ||
        Math.abs(nextBlock.position.z - block.position.z) > 1e-4;

      if (changed) {
        updates.push({ id: block.id, position: nextBlock.position });
      }
    }

    lastValidGridSize = nextGridSize;

    for (const item of updates) {
      updateBlockInState(item.id, { position: item.position }, 'gridResize');
    }
  });

  // --- Eventos de mouse no canvas 3D ---
  function onPointerMove(event) {
    if (appState.activeTool === 'insert') {
      const hit = grid.updateGhostFromEvent(event, blocksGroup.children, appState.blocks);
      onCellHover?.(hit ? hit.cell.label : null);
      if (hit?.snappedPosition) {
        const { type, rotationY } = appState.insertConfig;
        const collides = hasBlockCollision(
          { type, position: hit.snappedPosition, scale: { x: 1, y: 1, z: 1 }, rotationY },
          appState.blocks
        );
        grid.setGhostBlocked(collides);
      } else {
        grid.setGhostBlocked(false);
      }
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
      const hit = grid.raycastPlacementFromEvent(event, blocksGroup.children, appState.blocks);
      if (!hit?.snappedPosition) return;

      const { type, color, rotationY } = appState.insertConfig;
      const snappedPos = hit.snappedPosition;

      const candidate = {
        type,
        position: {
          x: roundValue(snappedPos.x, 3),
          y: roundValue(snappedPos.y, 4),
          z: roundValue(snappedPos.z, 3)
        },
        scale: { x: 1.0, y: 1.0, z: 1.0 },
        rotationY
      };

      if (hasBlockCollision(candidate, appState.blocks)) {
        grid.setGhostBlocked(true);
        onActionBlocked?.('Espaço ocupado por outra peça.');
        return;
      }

      addBlockToState({
        id: generateBlockId(),
        ...candidate,
        color
      });
      // Atualiza preview imediatamente (ex: empilhar próxima peça sobre a recém-criada)
      const nextHit = grid.updateGhostFromEvent(event, blocksGroup.children, appState.blocks);
      if (nextHit?.snappedPosition) {
        const nextCollides = hasBlockCollision(
          { type, position: nextHit.snappedPosition, scale: { x: 1, y: 1, z: 1 }, rotationY },
          appState.blocks
        );
        grid.setGhostBlocked(nextCollides);
      }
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
          const currentBaseY = getBlockBaseY(selected);
          const snappedPos = snapBlockPositionToGrid({
            type: selected.type,
            position: selected.position,
            scale: selected.scale,
            rotationY: nextRotationY,
            gridSize: appState.gridSize,
            baseY: currentBaseY
          });

          const candidate = {
            id: selected.id,
            type: selected.type,
            position: snappedPos,
            scale: selected.scale,
            rotationY: nextRotationY
          };

          if (hasBlockCollision(candidate, appState.blocks, selected.id)) {
            onActionBlocked?.('Sem espaço livre para girar esta peça.');
            return;
          }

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
