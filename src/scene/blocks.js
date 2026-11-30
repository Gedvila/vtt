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
 * exatamente sobre o plano do tabuleiro (y = 0).
 */
export function computeGroundedY(type, scaleY = 1) {
  return (getBaseHeight(type) * scaleY) / 2;
}

function snapAxisToGrid(value, cellsCount, halfGrid) {
  const effectiveCells = Math.min(Math.max(1, cellsCount), halfGrid * 2);
  const halfSpan = effectiveCells / 2;
  const minCenter = -halfGrid + halfSpan;
  const maxCenter = halfGrid - halfSpan;

  const clamped = Math.min(Math.max(value, minCenter), maxCenter);

  // Blocos com largura par em células (2, 4, 6...) alinham o centro às linhas inteiras;
  // blocos com largura ímpar (1, 3, 5...) alinham o centro ao meio da célula (k + 0.5).
  const snapped =
    effectiveCells % 2 === 0
      ? Math.round(clamped)
      : Math.floor(clamped) + 0.5;

  return Math.min(Math.max(snapped, minCenter), maxCenter);
}

/**
 * Calcula a posição (x, y, z) presa ao grid e dentro dos limites do tabuleiro quadrado
 * (N x N), levando em conta as dimensões base da primitiva, a escala atual e a rotação Y.
 */
export function snapBlockPositionToGrid({
  type,
  position,
  scale = { x: 1, y: 1, z: 1 },
  rotationY = 0,
  gridSize = 16
}) {
  const meta = getPrimitiveMetadata(type);
  const sx = Number.isFinite(scale?.x) ? scale.x : 1;
  const sy = Number.isFinite(scale?.y) ? scale.y : 1;
  const sz = Number.isFinite(scale?.z) ? scale.z : 1;

  const sizeX = meta.baseSize.x * sx;
  const sizeZ = meta.baseSize.z * sz;

  const rad = THREE.MathUtils.degToRad(rotationY || 0);
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));

  const worldWidthX = absCos * sizeX + absSin * sizeZ;
  const worldDepthZ = absSin * sizeX + absCos * sizeZ;

  const cellsX = Math.max(1, Math.round(worldWidthX));
  const cellsZ = Math.max(1, Math.round(worldDepthZ));

  const halfGrid = Math.max(4, (Number(gridSize) || 16) / 2);

  const rawX = Number.isFinite(position?.x) ? position.x : 0;
  const rawZ = Number.isFinite(position?.z) ? position.z : 0;

  return {
    x: snapAxisToGrid(rawX, cellsX, halfGrid),
    y: computeGroundedY(type, sy),
    z: snapAxisToGrid(rawZ, cellsZ, halfGrid)
  };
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
