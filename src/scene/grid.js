import * as THREE from 'three';
import {
  computeGroundedY,
  computeSupportBaseY,
  createGhostMesh,
  disposeBlockMesh,
  getBaseHeight,
  getSharedGeometry,
  snapBlockPositionToGrid
} from './blocks.js';

const DEFAULT_TEXTURE_CONFIG = {
  baseColor: '#252b38',
  checkerColor: '#2a3140',
  secondaryLineColor: 'rgba(148, 163, 184, 0.22)',
  primaryLineColor: 'rgba(148, 163, 184, 0.52)',
  axisLineColor: 'rgba(96, 165, 250, 0.55)',
  coordColor: 'rgba(203, 213, 225, 0.35)',
  showGridLines: false,
  showCoordinates: false,
  majorStep: 4
};

/**
 * Converte índice de coluna em rótulo estilo tabuleiro RPG (A..Z, AA..AF).
 */
function columnToLabel(index) {
  let n = index;
  let label = '';
  while (n >= 0) {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

/**
 * Desenha proceduralmente a textura do grid quadrado (N x N) em um HTMLCanvasElement 2D
 * (piso base em padrão xadrez sutil, linhas secundárias/primárias e coordenadas).
 */
function drawGridCanvas(canvas, gridSize, config) {
  const ctx = canvas.getContext('2d');
  const sizePx = canvas.width;
  const cellPx = sizePx / gridSize;

  ctx.clearRect(0, 0, sizePx, sizePx);

  // 1. Piso base com alternância sutil por célula (facilita leitura espacial)
  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const isAlt = (row + col) % 2 === 1;
      ctx.fillStyle = isAlt ? config.checkerColor : config.baseColor;
      ctx.fillRect(col * cellPx, row * cellPx, cellPx, cellPx);
    }
  }

  // 2. Linhas secundárias e primárias do grid
  if (config.showGridLines) {
    for (let i = 0; i <= gridSize; i += 1) {
      const pos = Math.round(i * cellPx) + 0.5;
      const isCenter = i === gridSize / 2;
      const isMajor = i % config.majorStep === 0;

      ctx.beginPath();
      if (isCenter) {
        ctx.strokeStyle = config.axisLineColor;
        ctx.lineWidth = 2.5;
      } else if (isMajor) {
        ctx.strokeStyle = config.primaryLineColor;
        ctx.lineWidth = 2;
      } else {
        ctx.strokeStyle = config.secondaryLineColor;
        ctx.lineWidth = 1;
      }

      // Linha vertical (constante em X)
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, sizePx);
      // Linha horizontal (constante em Z)
      ctx.moveTo(0, pos);
      ctx.lineTo(sizePx, pos);
      ctx.stroke();
    }
  }

  // 3. Coordenadas sutis em cada célula (ex: A1..P16, A1..AF32)
  if (config.showCoordinates) {
    const fontSize = Math.max(8, Math.min(18, Math.floor(cellPx * 0.2)));
    ctx.fillStyle = config.coordColor;
    ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const pad = Math.max(3, Math.floor(cellPx * 0.08));
    for (let row = 0; row < gridSize; row += 1) {
      for (let col = 0; col < gridSize; col += 1) {
        const label = `${columnToLabel(col)}${row + 1}`;
        ctx.fillText(label, col * cellPx + pad, row * cellPx + pad);
      }
    }
  }

  // 4. Borda externa de acabamento
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, sizePx - 4, sizePx - 4);
}

/**
 * Cria o tabuleiro quadrado (N x N) no plano XZ com THREE.CanvasTexture dinâmica,
 * suporte a redimensionamento quadrado em tempo real, Raycaster com snap ao centro
 * da célula e preview fantasma (ghost mesh).
 */
export function createGridSystem(scene, camera, renderer, options = {}) {
  let currentGridSize = options.gridSize ?? 16;
  let currentHalfSize = currentGridSize / 2;
  const textureConfig = { ...DEFAULT_TEXTURE_CONFIG, ...(options.textureConfig || {}) };

  const gridCanvas = document.createElement('canvas');
  gridCanvas.width = 1024;
  gridCanvas.height = 1024;
  drawGridCanvas(gridCanvas, currentGridSize, textureConfig);

  const gridTexture = new THREE.CanvasTexture(gridCanvas);
  gridTexture.colorSpace = THREE.SRGBColorSpace;
  gridTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  gridTexture.needsUpdate = true;

  // Chão sobre PlaneGeometry(N, N) rotacionado -PI/2 em X para alinhar ao plano XZ em y = 0
  let groundGeometry = new THREE.PlaneGeometry(currentGridSize, currentGridSize);
  const groundMaterial = new THREE.MeshStandardMaterial({
    map: gridTexture,
    roughness: 0.88,
    metalness: 0.06
  });

  const groundMesh = new THREE.Mesh(groundGeometry, groundMaterial);
  groundMesh.name = 'tabletop-grid-ground';
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.position.set(0, 0, 0);
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);

  // Base/moldura física discreta sob o tabuleiro (y < 0)
  let baseGeometry = new THREE.BoxGeometry(currentGridSize + 0.5, 0.35, currentGridSize + 0.5);
  const baseMaterial = new THREE.MeshStandardMaterial({
    color: 0x1a1f2b,
    roughness: 0.85,
    metalness: 0.15
  });
  const tabletopBase = new THREE.Mesh(baseGeometry, baseMaterial);
  tabletopBase.name = 'tabletop-base-frame';
  tabletopBase.position.set(0, -0.18, 0);
  tabletopBase.receiveShadow = true;
  scene.add(tabletopBase);

  // Raycaster, vetor NDC e normal auxiliar reutilizados para evitar alocações
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const worldNormalAux = new THREE.Vector3();

  // Estado atual do preview fantasma (ghost mesh)
  const ghostState = {
    type: options.initialInsertConfig?.type || 'cube',
    color: options.initialInsertConfig?.color || '#7a7f87',
    rotationY: options.initialInsertConfig?.rotationY || 0,
    elevation: options.initialInsertConfig?.elevation || 0,
    enabled: true,
    blocked: false
  };

  const ghostMesh = createGhostMesh(ghostState.type, ghostState.color, ghostState.rotationY);
  ghostMesh.visible = false;
  scene.add(ghostMesh);

  let lastHit = null;

  /**
   * Atualiza a CanvasTexture dinâmica do chão.
   */
  function redrawGridTexture(partialConfig = {}) {
    Object.assign(textureConfig, partialConfig);
    drawGridCanvas(gridCanvas, currentGridSize, textureConfig);
    gridTexture.needsUpdate = true;
  }

  /**
   * Redimensiona o tabuleiro mantendo-o sempre em formato quadrado (N x N),
   * descartando corretamente as geometrias antigas para evitar vazamento de VRAM.
   */
  function setGridSize(nextSize) {
    const numeric = Number(nextSize);
    if (!Number.isFinite(numeric)) return;
    const clamped = Math.min(Math.max(Math.round(numeric), 8), 32);
    const evenSize = clamped % 2 === 0 ? clamped : Math.min(clamped + 1, 32);

    if (evenSize === currentGridSize) return;

    currentGridSize = evenSize;
    currentHalfSize = currentGridSize / 2;

    const oldGroundGeometry = groundGeometry;
    groundGeometry = new THREE.PlaneGeometry(currentGridSize, currentGridSize);
    groundGeometry.computeBoundingBox();
    groundGeometry.computeBoundingSphere();
    groundMesh.geometry = groundGeometry;
    groundMesh.updateMatrixWorld(true);
    oldGroundGeometry.dispose();

    const oldBaseGeometry = baseGeometry;
    baseGeometry = new THREE.BoxGeometry(currentGridSize + 0.5, 0.35, currentGridSize + 0.5);
    baseGeometry.computeBoundingBox();
    baseGeometry.computeBoundingSphere();
    tabletopBase.geometry = baseGeometry;
    tabletopBase.updateMatrixWorld(true);
    oldBaseGeometry.dispose();

    drawGridCanvas(gridCanvas, currentGridSize, textureConfig);
    gridTexture.needsUpdate = true;

    lastHit = null;
    ghostMesh.visible = false;
  }

  /**
   * Calcula a posição presa ao grid atual para qualquer bloco (inserção, movimento ou edição).
   */
  function snapPositionForBlock({ type, position, scale, rotationY, baseY = 0 }) {
    return snapBlockPositionToGrid({
      type,
      position,
      scale,
      rotationY,
      gridSize: currentGridSize,
      baseY
    });
  }

  function pointToCellInfo(point) {
    const clampedX = Math.min(Math.max(point.x, -currentHalfSize), currentHalfSize - 1e-6);
    const clampedZ = Math.min(Math.max(point.z, -currentHalfSize), currentHalfSize - 1e-6);
    const col = Math.floor(clampedX + currentHalfSize);
    const row = Math.floor(clampedZ + currentHalfSize);
    return {
      snapped: {
        x: Math.floor(clampedX) + 0.5,
        z: Math.floor(clampedZ) + 0.5
      },
      cell: {
        col,
        row,
        label: `${columnToLabel(col)}${row + 1}`
      }
    };
  }

  /**
   * Converte coordenadas de tela do mouse para NDC [-1, +1] e realiza o
   * raycasting contra o plano do tabuleiro, retornando a célula com snap.
   */
  function raycastGridFromEvent(pointerEvent) {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    pointerNdc.x = ((pointerEvent.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((pointerEvent.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObject(groundMesh, false);
    if (hits.length === 0) {
      return null;
    }

    const point = hits[0].point;
    const info = pointToCellInfo(point);
    return {
      point,
      snapped: info.snapped,
      cell: info.cell
    };
  }

  /**
   * Raycast completo de posicionamento no modo Inserir:
   * - Se `ghostState.elevation > 0` (definido pela barra lateral): projeta no grid e
   *   posiciona a peça flutuando no ar na altura exata escolhida.
   * - Se `ghostState.elevation === 0`: testa chão + peças existentes, empilhando
   *   automaticamente sobre o topo de blocos clicados ou encostando nas faces laterais.
   */
  function raycastPlacementFromEvent(pointerEvent, blockMeshes = [], existingBlocks = []) {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    pointerNdc.x = ((pointerEvent.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((pointerEvent.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointerNdc, camera);

    const { type, rotationY, elevation } = ghostState;
    const unitScale = { x: 1, y: 1, z: 1 };

    // 1. Modo No Ar (ativado exclusivamente pela barra lateral com elevação > 0)
    if (elevation > 0) {
      const groundHits = raycaster.intersectObject(groundMesh, false);
      if (groundHits.length === 0) return null;

      const point = groundHits[0].point;
      const snappedPosition = snapPositionForBlock({
        type,
        position: point,
        scale: unitScale,
        rotationY,
        baseY: elevation
      });
      const info = pointToCellInfo(snappedPosition);
      return {
        point,
        snapped: info.snapped,
        cell: info.cell,
        snappedPosition,
        baseY: elevation
      };
    }

    // 2. Modo Chão / Empilhamento automático (chão + blocos existentes)
    const targets = blockMeshes.length > 0 ? [groundMesh, ...blockMeshes] : [groundMesh];
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return null;

    const firstHit = hits[0];
    let targetPoint = firstHit.point;
    let baseY = 0;

    if (firstHit.object !== groundMesh) {
      if (firstHit.face) {
        worldNormalAux
          .copy(firstHit.face.normal)
          .transformDirection(firstHit.object.matrixWorld);
      } else {
        worldNormalAux.set(0, 1, 0);
      }

      if (worldNormalAux.y >= 0.45) {
        // Acertou o topo de um bloco -> empilha sobre a maior superfície abaixo do footprint
        const tentativeXZ = snapPositionForBlock({
          type,
          position: firstHit.point,
          scale: unitScale,
          rotationY,
          baseY: 0
        });
        baseY = computeSupportBaseY({
          type,
          position: tentativeXZ,
          scale: unitScale,
          rotationY,
          existingBlocks
        });
      } else {
        // Acertou a face lateral -> desloca levemente para fora da face para encostar ao lado
        targetPoint = {
          x: firstHit.point.x + worldNormalAux.x * 0.25,
          y: firstHit.point.y,
          z: firstHit.point.z + worldNormalAux.z * 0.25
        };
        const tentativeXZ = snapPositionForBlock({
          type,
          position: targetPoint,
          scale: unitScale,
          rotationY,
          baseY: 0
        });
        baseY = computeSupportBaseY({
          type,
          position: tentativeXZ,
          scale: unitScale,
          rotationY,
          existingBlocks,
          maxBaseY: Math.max(0, firstHit.point.y)
        });
      }
    }

    const snappedPosition = snapPositionForBlock({
      type,
      position: targetPoint,
      scale: unitScale,
      rotationY,
      baseY
    });
    const info = pointToCellInfo(snappedPosition);

    return {
      point: targetPoint,
      snapped: info.snapped,
      cell: info.cell,
      snappedPosition,
      baseY
    };
  }

  function setGhostConfig({ type, color, rotationY, elevation } = {}) {
    if (type && type !== ghostState.type) {
      ghostState.type = type;
      ghostMesh.geometry = getSharedGeometry(type);
      ghostMesh.userData.type = type;
      ghostMesh.userData.baseHeight = getBaseHeight(type);
    }

    if (typeof color === 'string') {
      ghostState.color = color;
      if (!ghostState.blocked) {
        ghostMesh.material.color.set(color);
      }
    }

    if (typeof rotationY === 'number') {
      ghostState.rotationY = rotationY;
      ghostMesh.rotation.y = THREE.MathUtils.degToRad(rotationY);
    }

    if (typeof elevation === 'number' && Number.isFinite(elevation)) {
      ghostState.elevation = Math.max(0, elevation);
    }

    if (lastHit) {
      const nextBaseY =
        ghostState.elevation > 0 ? ghostState.elevation : (lastHit.baseY ?? 0);
      const snappedPos = snapPositionForBlock({
        type: ghostState.type,
        position: lastHit.point,
        scale: { x: 1, y: 1, z: 1 },
        rotationY: ghostState.rotationY,
        baseY: nextBaseY
      });
      ghostMesh.position.set(snappedPos.x, snappedPos.y, snappedPos.z);
    }
  }

  /**
   * Destaca o preview fantasma em vermelho quando há colisão com uma peça existente.
   */
  function setGhostBlocked(blocked) {
    const nextBlocked = Boolean(blocked);
    if (ghostState.blocked === nextBlocked) return;
    ghostState.blocked = nextBlocked;

    if (nextBlocked) {
      ghostMesh.material.color.set('#ef4444');
      ghostMesh.material.opacity = 0.55;
    } else {
      ghostMesh.material.color.set(ghostState.color);
      ghostMesh.material.opacity = 0.45;
    }
  }

  function setGhostEnabled(enabled) {
    ghostState.enabled = Boolean(enabled);
    if (!ghostState.enabled) {
      ghostMesh.visible = false;
      setGhostBlocked(false);
    }
  }

  function hideGhost() {
    ghostMesh.visible = false;
    setGhostBlocked(false);
    lastHit = null;
  }

  function updateGhostFromEvent(pointerEvent, blockMeshes = [], existingBlocks = []) {
    if (!ghostState.enabled) {
      ghostMesh.visible = false;
      return null;
    }

    const hit = raycastPlacementFromEvent(pointerEvent, blockMeshes, existingBlocks);
    lastHit = hit;

    if (!hit) {
      ghostMesh.visible = false;
      setGhostBlocked(false);
      return null;
    }

    const { x, y, z } = hit.snappedPosition;
    ghostMesh.position.set(x, y, z);
    ghostMesh.visible = true;
    return hit;
  }

  function dispose() {
    scene.remove(groundMesh);
    groundGeometry.dispose();
    groundMaterial.dispose();
    gridTexture.dispose();

    scene.remove(tabletopBase);
    baseGeometry.dispose();
    baseMaterial.dispose();

    disposeBlockMesh(ghostMesh, scene);
  }

  return {
    get gridSize() {
      return currentGridSize;
    },
    get halfSize() {
      return currentHalfSize;
    },
    groundMesh,
    gridTexture,
    ghostMesh,
    textureConfig,
    setGridSize,
    snapPositionForBlock,
    redrawGridTexture,
    raycastGridFromEvent,
    raycastPlacementFromEvent,
    setGhostConfig,
    setGhostBlocked,
    setGhostEnabled,
    hideGhost,
    updateGhostFromEvent,
    getLastHit: () => lastHit,
    dispose
  };
}
