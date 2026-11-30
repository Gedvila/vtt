import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Cria e configura a cena 3D principal (WebGLRenderer, PerspectiveCamera,
 * iluminação de 3 pontos com sombras suaves e OrbitControls).
 */
export function createSceneContext(container) {
  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x141821);
  scene.fog = new THREE.Fog(0x141821, 52, 135);

  // Câmera perspectiva inicial em (12, 12, 12) focada na origem (0, 0, 0)
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 180);
  camera.position.set(12, 12, 12);
  camera.lookAt(0, 0, 0);

  // Renderer com antialias, sombras PCFSoft e pixelRatio limitado a 2
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;

  container.appendChild(renderer.domElement);

  // --- Iluminação de 3 fontes ---
  const hemiLight = new THREE.HemisphereLight(0xddeeff, 0x2a2d34, 0.9);
  hemiLight.position.set(0, 20, 0);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
  keyLight.position.set(10, 18, 10);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 75;
  keyLight.shadow.camera.left = -12;
  keyLight.shadow.camera.right = 12;
  keyLight.shadow.camera.top = 12;
  keyLight.shadow.camera.bottom = -12;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x88aaff, 0.35);
  fillLight.position.set(-10, 8, -10);
  scene.add(fillLight);

  // --- OrbitControls ---
  const orbitControls = new OrbitControls(camera, renderer.domElement);
  orbitControls.enableDamping = true;
  orbitControls.dampingFactor = 0.08;
  orbitControls.maxPolarAngle = Math.PI / 2 - 0.05;
  orbitControls.minDistance = 4;
  orbitControls.maxDistance = 38;
  orbitControls.target.set(0, 0, 0);
  orbitControls.update();

  // Grupo dedicado aos blocos do mapa para facilitar raycasting e organização
  const blocksGroup = new THREE.Group();
  blocksGroup.name = 'map-blocks';
  scene.add(blocksGroup);

  /**
   * Ajusta dinamicamente o frustum de sombra, neblina e distância máxima de zoom
   * sempre que o tamanho do tabuleiro quadrado (N x N) é alterado.
   */
  function updateSceneForGridSize(gridSize) {
    const size = Math.max(8, Number(gridSize) || 16);
    const shadowExtent = Math.max(12, size * 0.72);

    keyLight.shadow.camera.left = -shadowExtent;
    keyLight.shadow.camera.right = shadowExtent;
    keyLight.shadow.camera.top = shadowExtent;
    keyLight.shadow.camera.bottom = -shadowExtent;
    keyLight.shadow.camera.far = Math.max(60, size * 3.5);
    keyLight.shadow.camera.updateProjectionMatrix();

    orbitControls.maxDistance = Math.max(38, size * 2.4);

    if (scene.fog) {
      scene.fog.near = Math.max(45, size * 2.8);
      scene.fog.far = Math.max(120, size * 6.5);
    }
  }

  function handleResize() {
    const nextWidth = container.clientWidth || window.innerWidth;
    const nextHeight = container.clientHeight || window.innerHeight;
    if (nextWidth <= 0 || nextHeight <= 0) return;

    camera.aspect = nextWidth / nextHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(nextWidth, nextHeight);
  }

  window.addEventListener('resize', handleResize);

  function dispose() {
    window.removeEventListener('resize', handleResize);
    orbitControls.dispose();
    renderer.dispose();
    if (renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
  }

  return {
    scene,
    camera,
    renderer,
    orbitControls,
    blocksGroup,
    lights: {
      hemiLight,
      keyLight,
      fillLight
    },
    updateSceneForGridSize,
    handleResize,
    dispose
  };
}
