import * as THREE from 'three';
import {
  computeGroundedY,
  createGhostMesh,
  disposeBlockMesh,
  getBaseHeight,
  getSharedGeometry
} from './blocks.js';

const DEFAULT_TEXTURE_CONFIG = {
  baseColor: '#252b38',
  checkerColor: '#2a3140',
  secondaryLineColor: 'rgba(148, 163, 184, 0.22)',
  primaryLineColor: 'rgba(148, 163, 184, 0.52)',
  axisLineColor: 'rgba(96, 165, 250, 0.55)',
  coordColor: 'rgba(203, 213, 225, 0.35)',
  showGridLines: true,
  showCoordinates: true,
  majorStep: 4
};

/**
 * Converte índice de coluna (0..15) em letra estilo tabuleiro RPG (A..P).
 */
function columnToLabel(index) {
  return String.fromCharCode(65 + index);
}

/**
 * Desenha proceduralmente a textura do grid 16x16 em um HTMLCanvasElement 2D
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

  // 3. Coordenadas sutis em cada célula (ex: A1..P16)
  if (config.showCoordinates) {
    ctx.fillStyle = config.coordColor;
    ctx.font = `600 ${Math.max(10, Math.floor(cellPx * 0.17))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    const pad = Math.max(4, Math.floor(cellPx * 0.08));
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
 * Cria o tabuleiro 16x16 no plano XZ com THREE.CanvasTexture dinâmica,
 * sistema de Raycaster com snap ao centro da célula e preview fantasma (ghost mesh).
 */
export function createGridSystem(scene, camera, renderer, options = {}) {
  const gridSize = options.gridSize ?? 16;
  const halfSize = gridSize / 2;
  const textureConfig = { ...DEFAULT_TEXTURE_CONFIG, ...(options.textureConfig || {}) };

  // Canvas procedural 1024x1024 (64px por célula em um grid 16x16)
  const gridCanvas = document.createElement('canvas');
  gridCanvas.width = 1024;
  gridCanvas.height = 1024;
  drawGridCanvas(gridCanvas, gridSize, textureConfig);

  const gridTexture = new THREE.CanvasTexture(gridCanvas);
  gridTexture.colorSpace = THREE.SRGBColorSpace;
  gridTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  gridTexture.needsUpdate = true;

  // Chão sobre PlaneGeometry(16, 16) rotacionado -PI/2 em X para alinhar ao plano XZ em y = 0
  const groundGeometry = new THREE.PlaneGeometry(gridSize, gridSize);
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

  // Base/moldura física discreta sob o tabuleiro (y < 0) para dar volume ao tabletop
  const baseGeometry = new THREE.BoxGeometry(gridSize + 0.5, 0.35, gridSize + 0.5);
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

  // Raycaster e vetor NDC reutilizados para evitar alocações a cada pointermove
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  // Estado atual do preview fantasma (ghost mesh)
  const ghostState = {
    type: options.initialInsertConfig?.type || 'cube',
    color: options.initialInsertConfig?.color || '#7a7f87',
    rotationY: options.initialInsertConfig?.rotationY || 0,
    enabled: true
  };

  const ghostMesh = createGhostMesh(ghostState.type, ghostState.color, ghostState.rotationY);
  ghostMesh.visible = false;
  scene.add(ghostMesh);

  let lastHit = null;

  /**
   * Atualiza a CanvasTexture dinâmica do chão (suporta ajustes em tempo real via lil-gui).
   */
  function redrawGridTexture(partialConfig = {}) {
    Object.assign(textureConfig, partialConfig);
    drawGridCanvas(gridCanvas, gridSize, textureConfig);
    gridTexture.needsUpdate = true;
  }

  /**
   * Converte coordenadas de tela do mouse para NDC [-1, +1] e realiza o
   * raycasting contra o plano do tabuleiro, retornando a célula com snap:
   *   snapped.x = Math.floor(point.x) + 0.5
   *   snapped.z = Math.floor(point.z) + 0.5
   */
  function raycastGridFromEvent(pointerEvent) {
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    // Mapeamento tela -> Normalized Device Coordinates (NDC)
    pointerNdc.x = ((pointerEvent.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((pointerEvent.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObject(groundMesh, false);
    if (hits.length === 0) {
      return null;
    }

    const point = hits[0].point;

    // Clamp sutil no limite superior (+halfSize) para evitar Math.floor(+8) = 8 -> 8.5 fora do grid
    const clampedX = Math.min(Math.max(point.x, -halfSize), halfSize - 1e-6);
    const clampedZ = Math.min(Math.max(point.z, -halfSize), halfSize - 1e-6);

    const snappedX = Math.floor(clampedX) + 0.5;
    const snappedZ = Math.floor(clampedZ) + 0.5;

    const col = Math.floor(clampedX + halfSize);
    const row = Math.floor(clampedZ + halfSize);

    return {
      point,
      snapped: { x: snappedX, z: snappedZ },
      cell: {
        col,
        row,
        label: `${columnToLabel(col)}${row + 1}`
      }
    };
  }

  /**
   * Atualiza primitiva, cor e rotação do ghost mesh reaproveitando a geometria em cache.
   */
  function setGhostConfig({ type, color, rotationY } = {}) {
    if (type && type !== ghostState.type) {
      ghostState.type = type;
      ghostMesh.geometry = getSharedGeometry(type);
      ghostMesh.userData.type = type;
      ghostMesh.userData.baseHeight = getBaseHeight(type);
    }

    if (typeof color === 'string') {
      ghostState.color = color;
      ghostMesh.material.color.set(color);
    }

    if (typeof rotationY === 'number') {
      ghostState.rotationY = rotationY;
      ghostMesh.rotation.y = THREE.MathUtils.degToRad(rotationY);
    }

    // Recalcula Y para manter a base do ghost apoiada em y = 0 caso o tipo tenha mudado
    if (lastHit) {
      ghostMesh.position.set(
        lastHit.snapped.x,
        computeGroundedY(ghostState.type, 1),
        lastHit.snapped.z
      );
    }
  }

  function setGhostEnabled(enabled) {
    ghostState.enabled = Boolean(enabled);
    if (!ghostState.enabled) {
      ghostMesh.visible = false;
    }
  }

  function hideGhost() {
    ghostMesh.visible = false;
    lastHit = null;
  }

  /**
   * Move o ghost mesh para a célula intersectada sob o cursor.
   */
  function updateGhostFromEvent(pointerEvent) {
    if (!ghostState.enabled) {
      ghostMesh.visible = false;
      return null;
    }

    const hit = raycastGridFromEvent(pointerEvent);
    lastHit = hit;

    if (!hit) {
      ghostMesh.visible = false;
      return null;
    }

    ghostMesh.position.set(
      hit.snapped.x,
      computeGroundedY(ghostState.type, 1),
      hit.snapped.z
    );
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
    gridSize,
    halfSize,
    groundMesh,
    gridTexture,
    ghostMesh,
    textureConfig,
    redrawGridTexture,
    raycastGridFromEvent,
    setGhostConfig,
    setGhostEnabled,
    hideGhost,
    updateGhostFromEvent,
    getLastHit: () => lastHit,
    dispose
  };
}
