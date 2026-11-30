import { VALID_BLOCK_TYPES, generateBlockId } from '../state.js';
import { computeGroundedY } from '../scene/blocks.js';

export const MAP_SCHEMA_VERSION = '1.0';
export const AUTOSAVE_STORAGE_KEY = 'rpg_tabletop_3d_autosave_v1';

const SCALE_MIN = 0.2;
const SCALE_MAX = 8.0;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
const AUTOSAVE_DEBOUNCE_MS = 400;

let sessionCreatedAt = new Date().toISOString();
let autosaveTimerId = null;

function roundCoord(value) {
  return Math.round(value * 10000) / 10000;
}

function clampScale(value) {
  return Math.min(Math.max(value, SCALE_MIN), SCALE_MAX);
}

function normalizeRotationY(degrees) {
  const normalized = ((degrees % 360) + 360) % 360;
  return roundCoord(normalized);
}

function isFiniteVector3(vec) {
  return (
    vec !== null &&
    typeof vec === 'object' &&
    Number.isFinite(vec.x) &&
    Number.isFinite(vec.y) &&
    Number.isFinite(vec.z)
  );
}

/**
 * Serializa o estado atual do editor no formato fechado do Schema JSON v1.0 (Seção 5.1).
 */
export function serializeMap(state, mapName = 'Masmorra Inicial') {
  const nowIso = new Date().toISOString();
  const safeName =
    typeof mapName === 'string' && mapName.trim().length > 0
      ? mapName.trim()
      : 'Masmorra Inicial';

  const blocks = (state?.blocks || []).map((block) => ({
    id: String(block.id),
    type: block.type,
    position: {
      x: roundCoord(block.position.x),
      y: roundCoord(block.position.y),
      z: roundCoord(block.position.z)
    },
    scale: {
      x: roundCoord(clampScale(block.scale.x)),
      y: roundCoord(clampScale(block.scale.y)),
      z: roundCoord(clampScale(block.scale.z))
    },
    rotationY: normalizeRotationY(block.rotationY ?? 0),
    color: String(block.color).toLowerCase()
  }));

  return {
    schemaVersion: MAP_SCHEMA_VERSION,
    meta: {
      name: safeName,
      createdAt: sessionCreatedAt,
      updatedAt: nowIso
    },
    grid: {
      size: state?.gridSize ?? 16,
      cellSize: 1
    },
    blocks
  };
}

/**
 * Valida estritamente um payload de mapa JSON conforme as regras da Seção 5.1.
 * Retorna { valid: true, data, error: null } ou { valid: false, data: null, error }.
 */
export function validateMapPayload(jsonObj) {
  if (!jsonObj || typeof jsonObj !== 'object' || Array.isArray(jsonObj)) {
    return {
      valid: false,
      data: null,
      error: 'Arquivo JSON inválido: o conteúdo raiz deve ser um objeto.'
    };
  }

  if (jsonObj.schemaVersion !== MAP_SCHEMA_VERSION) {
    return {
      valid: false,
      data: null,
      error: `Versão de schema não suportada ("${String(jsonObj.schemaVersion)}"). Esperado: "${MAP_SCHEMA_VERSION}".`
    };
  }

  if (!Array.isArray(jsonObj.blocks)) {
    return {
      valid: false,
      data: null,
      error: 'Estrutura inválida: o campo "blocks" deve ser um array.'
    };
  }

  const seenIds = new Set();
  const normalizedBlocks = [];

  for (let i = 0; i < jsonObj.blocks.length; i += 1) {
    const raw = jsonObj.blocks[i];
    const prefix = `Bloco #${i + 1}`;

    if (!raw || typeof raw !== 'object') {
      return { valid: false, data: null, error: `${prefix}: item deve ser um objeto.` };
    }

    if (!VALID_BLOCK_TYPES.includes(raw.type)) {
      return {
        valid: false,
        data: null,
        error: `${prefix}: tipo "${String(raw.type)}" inválido. Permitidos: ${VALID_BLOCK_TYPES.join(', ')}.`
      };
    }

    if (!isFiniteVector3(raw.position)) {
      return {
        valid: false,
        data: null,
        error: `${prefix}: "position" deve conter x, y e z numéricos finitos.`
      };
    }

    if (!isFiniteVector3(raw.scale)) {
      return {
        valid: false,
        data: null,
        error: `${prefix}: "scale" deve conter x, y e z numéricos finitos.`
      };
    }

    if (typeof raw.rotationY !== 'number' || !Number.isFinite(raw.rotationY)) {
      return {
        valid: false,
        data: null,
        error: `${prefix}: "rotationY" deve ser um número finito em graus.`
      };
    }

    if (typeof raw.color !== 'string' || !HEX_COLOR_REGEX.test(raw.color)) {
      return {
        valid: false,
        data: null,
        error: `${prefix}: "color" ("${String(raw.color)}") deve ser um hexadecimal válido no formato #RRGGBB.`
      };
    }

    let id = typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim()
      : generateBlockId();

    while (seenIds.has(id)) {
      id = generateBlockId();
    }
    seenIds.add(id);

    const clampedScaleX = roundCoord(clampScale(raw.scale.x));
    const clampedScaleY = roundCoord(clampScale(raw.scale.y));
    const clampedScaleZ = roundCoord(clampScale(raw.scale.z));

    // Se scale.y precisou ser clampado, recalcula y para manter o bloco apoiado em y = 0;
    // caso contrário preserva exatamente position.y do payload importado.
    const wasScaleYClamped = Math.abs(clampedScaleY - raw.scale.y) > 1e-6;
    const posY = wasScaleYClamped
      ? roundCoord(computeGroundedY(raw.type, clampedScaleY))
      : roundCoord(raw.position.y);

    normalizedBlocks.push({
      id,
      type: raw.type,
      position: {
        x: roundCoord(raw.position.x),
        y: posY,
        z: roundCoord(raw.position.z)
      },
      scale: {
        x: clampedScaleX,
        y: clampedScaleY,
        z: clampedScaleZ
      },
      rotationY: normalizeRotationY(raw.rotationY),
      color: raw.color.toLowerCase()
    });
  }

  const nowIso = new Date().toISOString();
  const metaName =
    typeof jsonObj.meta?.name === 'string' && jsonObj.meta.name.trim().length > 0
      ? jsonObj.meta.name.trim()
      : 'Mapa Importado';

  const normalizedPayload = {
    schemaVersion: MAP_SCHEMA_VERSION,
    meta: {
      name: metaName,
      createdAt: typeof jsonObj.meta?.createdAt === 'string' ? jsonObj.meta.createdAt : nowIso,
      updatedAt: typeof jsonObj.meta?.updatedAt === 'string' ? jsonObj.meta.updatedAt : nowIso
    },
    grid: {
      size: Number.isFinite(jsonObj.grid?.size) ? jsonObj.grid.size : 16,
      cellSize: Number.isFinite(jsonObj.grid?.cellSize) ? jsonObj.grid.cellSize : 1
    },
    blocks: normalizedBlocks
  };

  return {
    valid: true,
    data: normalizedPayload,
    error: null
  };
}

/**
 * Gera e dispara o download do mapa atual em formato .json (Schema v1.0).
 */
export function downloadMapJson(state, filename = 'mapa-rpg-tabletop.json') {
  const safeFilename = filename.endsWith('.json') ? filename : `${filename}.json`;
  const payload = serializeMap(state);
  const jsonText = JSON.stringify(payload, null, 2);

  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFilename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // Libera o objeto URL após disparar o download
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return payload;
}

/**
 * Lê um arquivo .json selecionado pelo usuário e executa validação estrita.
 */
export async function readMapJsonFile(file) {
  if (!file) {
    return { valid: false, data: null, error: 'Nenhum arquivo selecionado.' };
  }

  try {
    const rawText = await file.text();
    const parsed = JSON.parse(rawText);
    const result = validateMapPayload(parsed);
    if (result.valid && result.data.meta?.createdAt) {
      sessionCreatedAt = result.data.meta.createdAt;
    }
    return result;
  } catch (err) {
    return {
      valid: false,
      data: null,
      error: `Falha ao ler JSON: ${err instanceof Error ? err.message : 'arquivo malformado.'}`
    };
  }
}

function writeSnapshotNow(state) {
  try {
    const payload = serializeMap(state);
    window.localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn('[mapSerializer] Falha ao salvar no localStorage:', err);
  }
}

/**
 * Salva o estado atual do mapa no localStorage com debounce de 400ms.
 */
export function saveToLocalStorage(state) {
  if (autosaveTimerId !== null) {
    clearTimeout(autosaveTimerId);
  }
  autosaveTimerId = setTimeout(() => {
    autosaveTimerId = null;
    writeSnapshotNow(state);
  }, AUTOSAVE_DEBOUNCE_MS);
}

/**
 * Restaura o mapa salvo automaticamente no localStorage, validando contra o Schema v1.0.
 * Retorna o payload normalizado ou null se não houver auto-save válido.
 */
export function loadFromLocalStorage() {
  try {
    const raw = window.localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);
    const result = validateMapPayload(parsed);
    if (!result.valid) {
      console.warn('[mapSerializer] Auto-save ignorado por falha de validação:', result.error);
      return null;
    }

    if (result.data.meta?.createdAt) {
      sessionCreatedAt = result.data.meta.createdAt;
    }
    return result.data;
  } catch (err) {
    console.warn('[mapSerializer] Erro ao restaurar auto-save do localStorage:', err);
    return null;
  }
}
