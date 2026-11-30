import './style.css';
import Stats from 'stats.js';
import {
  appState,
  replaceBlocksInState,
  stateEvents
} from './state.js';
import { createSceneContext } from './scene/scene.js';
import { createGridSystem } from './scene/grid.js';
import { createMapEditor } from './scene/editor.js';
import { createSidebar } from './ui/sidebar.js';
import {
  loadFromLocalStorage,
  saveToLocalStorage
} from './storage/mapSerializer.js';

/**
 * Bootstrap (Marcos 1 e 2):
 * - Cena Three.js (3 luzes, sombras PCFSoft, OrbitControls)
 * - Grid 16x16 com CanvasTexture dinâmica, Raycaster com snap e ghost mesh
 * - Editor completo no mouse/teclado (insert, edit com TransformControls, delete)
 * - Painel lateral com sincronização bidirecional (sidebar.js)
 * - Persistência JSON v1.0 validada e auto-save automático em localStorage
 * - Monitoramento contínuo de FPS via stats.js
 */
function bootstrap() {
  const canvasContainer = document.getElementById('canvas-container');
  const sidebarEl = document.getElementById('sidebar');

  if (!canvasContainer || !sidebarEl) {
    throw new Error('Containers #canvas-container ou #sidebar não encontrados no DOM.');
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
  const { scene, camera, renderer, orbitControls } = sceneCtx;

  // 3. Grid 16x16 com CanvasTexture dinâmica, Raycaster e ghost preview
  const grid = createGridSystem(scene, camera, renderer, {
    gridSize: appState.gridSize,
    initialInsertConfig: appState.insertConfig
  });

  // 4. Painel lateral completo (ferramentas, criação, edição sincronizada e arquivos)
  const sidebar = createSidebar(sidebarEl);

  // 5. Editor 3D (insert / edit com TransformControls / delete)
  createMapEditor({
    sceneCtx,
    grid,
    onCellHover: (cellLabel) => sidebar.setHoveredCell(cellLabel)
  });

  // 6. Restaura automaticamente o último mapa salvo no localStorage (se houver)
  const restoredMap = loadFromLocalStorage();
  if (restoredMap && restoredMap.blocks.length > 0) {
    replaceBlocksInState(restoredMap.blocks);
    sidebar.showFeedback(
      `Mapa restaurado do auto-save (${restoredMap.blocks.length} blocos).`,
      'info'
    );
  }

  // 7. Auto-save com debounce de 400ms em qualquer alteração nos blocos
  stateEvents.on('blocks:change', () => {
    saveToLocalStorage(appState);
  });

  // 8. Loop principal de renderização (renderer.setAnimationLoop)
  renderer.setAnimationLoop(() => {
    stats.begin();
    orbitControls.update();
    renderer.render(scene, camera);
    stats.end();
  });
}

bootstrap();
