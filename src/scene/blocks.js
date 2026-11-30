import * as THREE from 'three';

/**
 * Catálogo fechado das 5 primitivas puras do Three.js (Seção 3.2 do Blueprint).
 * Todas possuem pivot centralizado em (0, 0, 0), permitindo apoiar a base
 * exatamente no plano y = 0 via: position.y = (baseHeight * scale.y) / 2.
 */
export const PRIMITIVE_CATALOG = {
  cube: {
    id: 'cube',
    label: 'Cubo',
    baseSize: { x: 1.0, y: 1.0, z: 1.0 },
    baseHeight: 1.0
  },
  parallelepiped: {
    id: 'parallelepiped',
    label: 'Paralelepípedo',
    baseSize: { x: 2.0, y: 1.0, z: 1.0 },
    baseHeight: 1.0
  },
  rectangle: {
    id: 'rectangle',
    label: 'Retângulo / Plataforma',
    baseSize: { x: 2.0, y: 0.25, z: 1.0 },
    baseHeight: 0.25
  },
  sphere: {
    id: 'sphere',
    label: 'Esfera',
    baseSize: { x: 1.0, y: 1.0, z: 1.0 },
    baseHeight: 1.0
  },
  arch: {
    id: 'arch',
    label: 'Arco',
    baseSize: { x: 2.0, y: 1.8, z: 0.6 },
    baseHeight: 1.8
  }
};

export const PRIMITIVE_LIST = Object.values(PRIMITIVE_CATALOG);

/**
 * Cache de geometrias compartilhadas por tipo de primitiva para economizar VRAM.
 * Nunca chamar geometry.dispose() ao excluir um bloco individual.
 */
const geometryCache = new Map();

/**
 * Constrói a ExtrudeGeometry do Arco (2.0 x 1.8 x 0.6) com vão semicircular
 * inferior de raio 0.65 centrado em (x = 0, y = 0.8), e centraliza o pivot.
 */
function buildArchGeometry() {
  const halfWidth = 1.0;
  const totalHeight = 1.8;
  const archRadius = 0.65;
  const archCenterY = 0.8;

  const shape = new THREE.Shape();
  // Contorno externo do portal (largura 2.0, altura 1.8)
  shape.moveTo(-halfWidth, 0);
  shape.lineTo(-halfWidth, totalHeight);
  shape.lineTo(halfWidth, totalHeight);
  shape.lineTo(halfWidth, 0);

  // Recorte do vão inferior com topo semicircular (centro x=0, y=0.8, raio 0.65)
  shape.lineTo(archRadius, 0);
  shape.lineTo(archRadius, archCenterY);
  shape.absarc(0, archCenterY, archRadius, 0, Math.PI, false);
  shape.lineTo(-archRadius, 0);
  shape.closePath();

  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.6,
    bevelEnabled: false,
    curveSegments: 24
  });

  // Centraliza a bounding box em (0, 0, 0): X in [-1, 1], Y in [-0.9, 0.9], Z in [-0.3, 0.3]
  geometry.center();
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Retorna a geometria base compartilhada para o tipo solicitado, criando e
 * armazenando em cache na primeira chamada.
 */
export function getSharedGeometry(type) {
  if (geometryCache.has(type)) {
    return geometryCache.get(type);
  }

  let geometry;
  switch (type) {
    case 'cube':
      geometry = new THREE.BoxGeometry(1, 1, 1);
      break;
    case 'parallelepiped':
      geometry = new THREE.BoxGeometry(2, 1, 1);
      break;
    case 'rectangle':
      geometry = new THREE.BoxGeometry(2, 0.25, 1);
      break;
    case 'sphere':
      geometry = new THREE.SphereGeometry(0.5, 24, 16);
      break;
    case 'arch':
      geometry = buildArchGeometry();
      break;
    default:
      throw new Error(`Tipo de primitiva desconhecido: "${type}"`);
  }

  geometryCache.set(type, geometry);
  return geometry;
}

export function getPrimitiveMetadata(type) {
  const meta = PRIMITIVE_CATALOG[type];
  if (!meta) {
    throw new Error(`Tipo de primitiva desconhecido: "${type}"`);
  }
  return meta;
}

export function getBaseHeight(type) {
  return getPrimitiveMetadata(type).baseHeight;
}

/**
 * Calcula a coordenada Y do centro da mesh para que sua base repouse
 * exatamente sobre o plano do tabuleiro (y = 0) ou em uma elevação `baseY`.
 */
export function computeGroundedY(type, scaleY = 1, baseY = 0) {
  const safeBaseY = Math.max(0, Number(baseY) || 0);
  return safeBaseY + (getBaseHeight(type) * scaleY) / 2;
}

/**
 * Retorna a elevação atual da base de um bloco (0 = apoiado no chão, > 0 = empilhado ou no ar).
 */
export function getBlockBaseY(block) {
  if (!block || !block.position) return 0;
  const halfHeight = (getBaseHeight(block.type) * (block.scale?.y ?? 1)) / 2;
  return Math.max(0, roundPrecision(block.position.y - halfHeight, 4));
}

const HALF_CELL_STEP = 0.5;
const MIN_SCALE_FACTOR = 0.2;
const MAX_SCALE_FACTOR = 8.0;
const COLLISION_EPSILON = 1e-4;

function roundPrecision(value, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Quantiza uma dimensão física (em unidades do grid) para o múltiplo mais próximo
 * de meia célula (0.5, 1.0, 1.5, 2.0, ...), respeitando os limites do tabuleiro
 * e da escala permitida da primitiva.
 */
export function quantizeWorldDimToHalfCell(rawWorldDim, baseDim, maxGridDim = 16) {
  const minWorld = Math.max(HALF_CELL_STEP, Math.ceil((baseDim * MIN_SCALE_FACTOR) / HALF_CELL_STEP) * HALF_CELL_STEP);
  const maxWorld = Math.min(
    Math.floor((baseDim * MAX_SCALE_FACTOR) / HALF_CELL_STEP) * HALF_CELL_STEP,
    maxGridDim
  );
  const effectiveMax = Math.max(minWorld, maxWorld);
  const clamped = Math.min(Math.max(rawWorldDim, minWorld), effectiveMax);
  const snapped = Math.round(clamped / HALF_CELL_STEP) * HALF_CELL_STEP;
  return Math.min(Math.max(snapped, minWorld), effectiveMax);
}

/**
 * Converte uma escala bruta { x, y, z } para que os eixos redimensionados ocupem
 * sempre múltiplos exatos de meia célula (0.5) ou célula inteira (1.0, 1.5, 2.0...).
 */
export function quantizeBlockScale(type, rawScale, gridSize = 16) {
  const meta = getPrimitiveMetadata(type);
  const maxDim = Math.max(4, Number(gridSize) || 16);

  const worldX = quantizeWorldDimToHalfCell(
    (Number(rawScale?.x) || 1) * meta.baseSize.x,
    meta.baseSize.x,
    maxDim
  );
  const worldY = quantizeWorldDimToHalfCell(
    (Number(rawScale?.y) || 1) * meta.baseSize.y,
    meta.baseSize.y,
    MAX_SCALE_FACTOR * meta.baseSize.y
  );
  const worldZ = quantizeWorldDimToHalfCell(
    (Number(rawScale?.z) || 1) * meta.baseSize.z,
    meta.baseSize.z,
    maxDim
  );

  return {
    x: roundPrecision(worldX / meta.baseSize.x, 4),
    y: roundPrecision(worldY / meta.baseSize.y, 4),
    z: roundPrecision(worldZ / meta.baseSize.z, 4)
  };
}

/**
 * Retorna as dimensões físicas (em unidades do grid) nos eixos locais da peça.
 */
export function getBlockLocalWorldDimensions(type, scale = { x: 1, y: 1, z: 1 }) {
  const meta = getPrimitiveMetadata(type);
  return {
    x: roundPrecision((Number(scale?.x) || 1) * meta.baseSize.x, 3),
    y: roundPrecision((Number(scale?.y) || 1) * meta.baseSize.y, 3),
    z: roundPrecision((Number(scale?.z) || 1) * meta.baseSize.z, 3)
  };
}

/**
 * Retorna as dimensões reais ocupadas no mundo após aplicar escala e rotação Y.
 */
export function getBlockWorldFootprint(type, scale = { x: 1, y: 1, z: 1 }, rotationY = 0) {
  const local = getBlockLocalWorldDimensions(type, scale);
  const rad = THREE.MathUtils.degToRad(rotationY || 0);
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));

  return {
    widthX: absCos * local.x + absSin * local.z,
    heightY: local.y,
    depthZ: absSin * local.x + absCos * local.z
  };
}

function snapAxisToGrid(centerValue, worldSpan, halfGrid) {
  const effectiveSpan = Math.min(Math.max(HALF_CELL_STEP, worldSpan), halfGrid * 2);
  const halfSpan = effectiveSpan / 2;
  const minLeft = -halfGrid;
  const maxLeft = halfGrid - effectiveSpan;

  const rawLeft = Math.min(Math.max(centerValue - halfSpan, minLeft), maxLeft);

  // Peças de largura inteira (1.0, 2.0, 3.0...) alinham as bordas às linhas inteiras do grid;
  // peças fracionárias de meia célula (0.5, 1.5, 2.5...) alinham em incrementos de 0.5 célula.
  const isWholeCells = Math.abs(effectiveSpan - Math.round(effectiveSpan)) < 1e-3;
  const snappedLeft = isWholeCells
    ? Math.round(rawLeft)
    : Math.round(rawLeft * 2) / 2;

  const clampedLeft = Math.min(Math.max(snappedLeft, minLeft), maxLeft);
  return roundPrecision(clampedLeft + halfSpan, 4);
}

/**
 * Calcula a posição (x, y, z) presa ao grid e dentro dos limites do tabuleiro quadrado
 * (N x N), levando em conta as dimensões base da primitiva, a escala atual, a rotação Y
 * e a elevação da base (`baseY`, onde 0 = chão e > 0 = empilhado ou no ar).
 */
export function snapBlockPositionToGrid({
  type,
  position,
  scale = { x: 1, y: 1, z: 1 },
  rotationY = 0,
  gridSize = 16,
  baseY = 0
}) {
  const footprint = getBlockWorldFootprint(type, scale, rotationY);
  const halfGrid = Math.max(4, (Number(gridSize) || 16) / 2);

  // Arredonda a ocupação horizontal para múltiplos de 0.5 para alinhamento consistente
  const alignedWidthX = Math.max(HALF_CELL_STEP, Math.round(footprint.widthX * 2) / 2);
  const alignedDepthZ = Math.max(HALF_CELL_STEP, Math.round(footprint.depthZ * 2) / 2);

  const rawX = Number.isFinite(position?.x) ? position.x : 0;
  const rawZ = Number.isFinite(position?.z) ? position.z : 0;
  const sy = Number.isFinite(scale?.y) ? scale.y : 1;

  return {
    x: snapAxisToGrid(rawX, alignedWidthX, halfGrid),
    y: roundPrecision(computeGroundedY(type, sy, baseY), 4),
    z: snapAxisToGrid(rawZ, alignedDepthZ, halfGrid)
  };
}

/**
 * Calcula a altura de apoio (topo mais alto abaixo do bloco na projeção XZ)
 * para empilhamento automático sobre peças existentes (ou 0 se o chão estiver livre).
 */
export function computeSupportBaseY({
  type,
  position,
  scale = { x: 1, y: 1, z: 1 },
  rotationY = 0,
  existingBlocks = [],
  ignoreBlockId = null,
  maxBaseY = Infinity
}) {
  if (!Array.isArray(existingBlocks) || existingBlocks.length === 0) {
    return 0;
  }

  const { widthX, depthZ } = getBlockWorldFootprint(type, scale, rotationY);
  const px = Number(position?.x) || 0;
  const pz = Number(position?.z) || 0;
  const minX = px - widthX / 2;
  const maxX = px + widthX / 2;
  const minZ = pz - depthZ / 2;
  const maxZ = pz + depthZ / 2;

  let highestTopY = 0;

  for (const other of existingBlocks) {
    if (!other || (ignoreBlockId !== null && other.id === ignoreBlockId)) {
      continue;
    }
    const box = computeBlockAABB(other);
    const overlapsXZ =
      minX < box.maxX - COLLISION_EPSILON &&
      maxX > box.minX + COLLISION_EPSILON &&
      minZ < box.maxZ - COLLISION_EPSILON &&
      maxZ > box.minZ + COLLISION_EPSILON;

    if (overlapsXZ && box.maxY <= maxBaseY + COLLISION_EPSILON && box.maxY > highestTopY) {
      highestTopY = box.maxY;
    }
  }

  return roundPrecision(highestTopY, 4);
}

/**
 * Calcula a caixa delimitadora alinhada aos eixos (AABB 3D) de um bloco no mundo.
 */
export function computeBlockAABB(blockLike) {
  const { widthX, heightY, depthZ } = getBlockWorldFootprint(
    blockLike.type,
    blockLike.scale,
    blockLike.rotationY
  );
  const px = Number(blockLike.position?.x) || 0;
  const py =
    typeof blockLike.position?.y === 'number'
      ? blockLike.position.y
      : computeGroundedY(blockLike.type, blockLike.scale?.y ?? 1);
  const pz = Number(blockLike.position?.z) || 0;

  return {
    minX: px - widthX / 2,
    maxX: px + widthX / 2,
    minY: py - heightY / 2,
    maxY: py + heightY / 2,
    minZ: pz - depthZ / 2,
    maxZ: pz + depthZ / 2
  };
}

/**
 * Testa se duas AABBs 3D se sobrepõem (com tolerância numérica para permitir
 * blocos perfeitamente encostados lado a lado sem falso positivo de colisão).
 */
export function aabbsOverlap(a, b, eps = COLLISION_EPSILON) {
  return (
    a.minX < b.maxX - eps &&
    a.maxX > b.minX + eps &&
    a.minY < b.maxY - eps &&
    a.maxY > b.minY + eps &&
    a.minZ < b.maxZ - eps &&
    a.maxZ > b.minZ + eps
  );
}

/**
 * Verifica se um bloco candidato colide com qualquer outro bloco existente no mapa.
 */
export function hasBlockCollision(candidateBlock, existingBlocks, ignoreBlockId = null) {
  if (!candidateBlock || !Array.isArray(existingBlocks) || existingBlocks.length === 0) {
    return false;
  }

  const candidateBox = computeBlockAABB(candidateBlock);

  for (const other of existingBlocks) {
    if (!other || (ignoreBlockId !== null && other.id === ignoreBlockId)) {
      continue;
    }
    const otherBox = computeBlockAABB(other);
    if (aabbsOverlap(candidateBox, otherBox)) {
      return true;
    }
  }

  return false;
}

/**
 * Busca a posição presa ao grid mais próxima que não colida com `placedBlocks`
 * dentro do tabuleiro `gridSize x gridSize` (usada ao reduzir o tamanho do tabuleiro).
 * Retorna { x, y, z } ou null caso não haja espaço livre no tabuleiro.
 */
export function findNearestFreeGridPosition(block, placedBlocks, gridSize = 16) {
  const baseY = getBlockBaseY(block);
  const initialPos = snapBlockPositionToGrid({
    type: block.type,
    position: block.position,
    scale: block.scale,
    rotationY: block.rotationY,
    gridSize,
    baseY
  });

  if (!hasBlockCollision({ ...block, position: initialPos }, placedBlocks, block.id)) {
    return initialPos;
  }

  const halfGrid = Math.max(4, (Number(gridSize) || 16) / 2);
  const visited = new Set([`${initialPos.x},${initialPos.z}`]);
  const maxSteps = Math.ceil(gridSize * 2);

  for (let radius = 1; radius <= maxSteps; radius += 1) {
    const offsetDist = radius * HALF_CELL_STEP;
    for (let dx = -radius; dx <= radius; dx += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        if (Math.abs(dx) !== radius && Math.abs(dz) !== radius) continue;

        const testPos = snapBlockPositionToGrid({
          type: block.type,
          position: {
            x: initialPos.x + dx * HALF_CELL_STEP,
            z: initialPos.z + dz * HALF_CELL_STEP
          },
          scale: block.scale,
          rotationY: block.rotationY,
          gridSize,
          baseY
        });

        const key = `${testPos.x},${testPos.z}`;
        if (visited.has(key)) continue;
        visited.add(key);

        if (Math.abs(testPos.x) > halfGrid || Math.abs(testPos.z) > halfGrid) continue;

        if (!hasBlockCollision({ ...block, position: testPos }, placedBlocks, block.id)) {
          return testPos;
        }
      }
    }
    if (offsetDist > gridSize) break;
  }

  return null;
}

/**
 * Cria a mesh 3D de um bloco de mapa com geometria compartilhada e material
 * exclusivo (MeshStandardMaterial com sombras habilitadas).
 */
export function createBlockMesh(blockData) {
  const { id, type, position, scale, rotationY = 0, color = '#7a7f87' } = blockData;
  const geometry = getSharedGeometry(type);
  const baseHeight = getBaseHeight(type);

  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: 0.7,
    metalness: 0.1
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = id;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const sx = scale?.x ?? 1;
  const sy = scale?.y ?? 1;
  const sz = scale?.z ?? 1;
  mesh.scale.set(sx, sy, sz);

  const px = position?.x ?? 0.5;
  const pz = position?.z ?? 0.5;
  const py = typeof position?.y === 'number' ? position.y : computeGroundedY(type, sy);
  mesh.position.set(px, py, pz);

  mesh.rotation.y = THREE.MathUtils.degToRad(rotationY);

  mesh.userData = {
    isMapBlock: true,
    blockId: id,
    type,
    baseHeight
  };

  return mesh;
}

/**
 * Cria uma mesh fantasma (preview semitransparente) para o modo insert.
 */
export function createGhostMesh(type, color = '#7a7f87', rotationY = 0) {
  const geometry = getSharedGeometry(type);
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: 0.6,
    metalness: 0.05,
    transparent: true,
    opacity: 0.45,
    depthWrite: false
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ghost-preview';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;
  mesh.rotation.y = THREE.MathUtils.degToRad(rotationY);
  mesh.userData = {
    isGhostPreview: true,
    type,
    baseHeight: getBaseHeight(type)
  };
  return mesh;
}

/**
 * Remove uma mesh da cena e descarta apenas seus materiais exclusivos,
 * preservando a geometria base compartilhada em cache.
 */
export function disposeBlockMesh(mesh, parent = null) {
  if (!mesh) return;

  const targetParent = parent || mesh.parent;
  if (targetParent) {
    targetParent.remove(mesh);
  }

  if (Array.isArray(mesh.material)) {
    mesh.material.forEach((mat) => mat?.dispose());
  } else if (mesh.material) {
    mesh.material.dispose();
  }
}

/**
 * Libera todas as geometrias compartilhadas (uso exclusivo no encerramento completo).
 */
export function disposeSharedGeometries() {
  for (const geometry of geometryCache.values()) {
    geometry.dispose();
  }
  geometryCache.clear();
}
