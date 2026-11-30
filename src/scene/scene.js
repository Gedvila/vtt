import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Cria e configura a cena 3D principal (WebGLRenderer, PerspectiveCamera,
 * iluminação de 3 pontos com sombras suaves e OrbitControls), conforme Seção 6.5.
 */
export function createSceneContext(container) {
  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x141821);
  scene.fog = new THREE.Fog(0x141821, 42, 110);

  // Câmera perspectiva inicial em (12, 12, 12) focada na origem (0, 0, 0)
  const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 150);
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

  // --- Iluminação de 3 fontes (Seção 6.5) ---
  const hemiLight = new THREE.HemisphereLight(0xddeeff, 0x2a2d34, 0.9);
  hemiLight.position.set(0, 20, 0);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.3);
  keyLight.position.set(10, 18, 10);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 55;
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

  // --- OrbitControls (Seção 6.5) ---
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

  // --- Monitor Tático PDI 3D (Seção 6.5: z = -9.5, y = 2.6, PlaneGeometry 3.2 x 2.4) ---
  let pdiMonitorGroup = null;
  let pdiMonitorTexture = null;
  const pdiMonitorDisposables = [];

  function disposePdiMonitor() {
    if (pdiMonitorGroup) {
      scene.remove(pdiMonitorGroup);
      pdiMonitorGroup = null;
    }
    if (pdiMonitorTexture) {
      pdiMonitorTexture.dispose();
      pdiMonitorTexture = null;
    }
    while (pdiMonitorDisposables.length > 0) {
      pdiMonitorDisposables.pop()?.dispose();
    }
  }

  /**
   * Cria e acopla o Monitor Tático PDI 3D atrás da borda norte do tabuleiro,
   * exibindo dinamicamente o displayCanvas processado pelo OpenCV.js via CanvasTexture.
   */
  function attachPdiMonitor(displayCanvas, visible = true) {
    disposePdiMonitor();
    if (!displayCanvas) return null;

    pdiMonitorGroup = new THREE.Group();
    pdiMonitorGroup.name = 'pdi-tactical-monitor';
    pdiMonitorGroup.position.set(0, 2.6, -9.5);
    pdiMonitorGroup.visible = Boolean(visible);

    // Moldura 3D discreta
    const frameGeom = new THREE.BoxGeometry(3.44, 2.64, 0.14);
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1c2331,
      roughness: 0.65,
      metalness: 0.3
    });
    const frameMesh = new THREE.Mesh(frameGeom, frameMat);
    frameMesh.castShadow = true;
    frameMesh.receiveShadow = true;
    pdiMonitorGroup.add(frameMesh);

    // Friso superior discreto para destacar o monitor tático
    const accentGeom = new THREE.BoxGeometry(3.44, 0.06, 0.16);
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0x3b82f6,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.55,
      roughness: 0.4,
      metalness: 0.2
    });
    const accentMesh = new THREE.Mesh(accentGeom, accentMat);
    accentMesh.position.set(0, 1.35, 0);
    pdiMonitorGroup.add(accentMesh);

    // Suportes verticais descendo até o plano do tabuleiro (y = 0 -> local y = -2.6)
    const legGeom = new THREE.BoxGeometry(0.14, 1.32, 0.14);
    const leftLeg = new THREE.Mesh(legGeom, frameMat);
    leftLeg.position.set(-1.1, -1.96, 0);
    leftLeg.castShadow = true;
    const rightLeg = new THREE.Mesh(legGeom, frameMat);
    rightLeg.position.set(1.1, -1.96, 0);
    rightLeg.castShadow = true;
    pdiMonitorGroup.add(leftLeg, rightLeg);

    // Textura dinâmica CanvasTexture alimentada pelo displayCanvas
    pdiMonitorTexture = new THREE.CanvasTexture(displayCanvas);
    pdiMonitorTexture.colorSpace = THREE.SRGBColorSpace;
    pdiMonitorTexture.minFilter = THREE.LinearFilter;
    pdiMonitorTexture.magFilter = THREE.LinearFilter;
    pdiMonitorTexture.generateMipmaps = false;
    pdiMonitorTexture.needsUpdate = true;

    // Tela 3.2 x 2.4 (proporção 4:3 compatível com 320x240)
    const screenGeom = new THREE.PlaneGeometry(3.2, 2.4);
    const screenMat = new THREE.MeshBasicMaterial({
      map: pdiMonitorTexture,
      toneMapped: false
    });
    const screenMesh = new THREE.Mesh(screenGeom, screenMat);
    screenMesh.name = 'pdi-monitor-screen';
    screenMesh.position.set(0, 0, 0.08);
    pdiMonitorGroup.add(screenMesh);

    pdiMonitorDisposables.push(
      frameGeom,
      frameMat,
      accentGeom,
      accentMat,
      legGeom,
      screenGeom,
      screenMat
    );

    scene.add(pdiMonitorGroup);
    return { group: pdiMonitorGroup, texture: pdiMonitorTexture };
  }

  function updatePdiMonitorTexture() {
    if (pdiMonitorTexture) {
      pdiMonitorTexture.needsUpdate = true;
    }
  }

  function setPdiMonitorVisible(visible) {
    if (pdiMonitorGroup) {
      pdiMonitorGroup.visible = Boolean(visible);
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
    disposePdiMonitor();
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
    attachPdiMonitor,
    updatePdiMonitorTexture,
    setPdiMonitorVisible,
    handleResize,
    dispose
  };
}
