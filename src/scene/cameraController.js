import * as THREE from 'three';
import { appState } from '../state.js';

/**
 * Controlador de câmera 3D por gestos de 1 mão sincronizado com OrbitControls (Seção 6.5).
 *
 * Regras cumpridas:
 * - Zero acoplamento com OpenCV/TensorFlow (recebe apenas GestureFrame puro).
 * - Pausa automaticamente quando gestos estão desativados ou durante arraste do TransformControls.
 * - Reutiliza vetores e objeto THREE.Spherical para zero alocação por frame.
 */

const MIN_PHI = 0.15;
const MAX_PHI = Math.PI / 2 - 0.08;
const MIN_RADIUS = 4;
const MAX_RADIUS = 38;

// Objetos auxiliares reutilizados entre frames para evitar pressão no Garbage Collector
const offsetVec = new THREE.Vector3();
const spherical = new THREE.Spherical();
const forwardXZ = new THREE.Vector3();
const rightXZ = new THREE.Vector3();
const panDelta = new THREE.Vector3();
const prevTarget = new THREE.Vector3();
const actualMove = new THREE.Vector3();

/**
 * Aplica os deltas contínuos do GestureFrame (ORBIT, PAN, ZOOM) sobre a câmera 3D
 * mantendo total coerência com o OrbitControls.update() do loop principal.
 */
export function applyGestureToCamera(gestureFrame, camera, orbitControls, visionConfig) {
  if (!gestureFrame || !camera || !orbitControls) return;
  if (!visionConfig?.gesturesEnabled) return;
  if (appState.runtime.isTransformDragging) return;
  if (gestureFrame.state === 'IDLE') return;

  const { state, deltaX, deltaY, deltaZoom } = gestureFrame;
  const orbitSensitivity = Number(visionConfig.orbitSensitivity) || 4.05;
  const panSensitivity = Number(visionConfig.panSensitivity) || 15.18;
  const zoomSensitivity = Number(visionConfig.zoomSensitivity) || 14.4;

  if (state === 'ORBIT') {
    if (deltaX === 0 && deltaY === 0) return;

    // Converte o vetor relativo (camera - target) para coordenadas esféricas (r, phi, theta):
    // - theta controla o azimute horizontal ao redor do eixo Y
    // - phi controla a elevação polar em relação ao eixo +Y (clampado para não atravessar o chão)
    offsetVec.copy(camera.position).sub(orbitControls.target);
    spherical.setFromVector3(offsetVec);

    spherical.theta -= deltaX * orbitSensitivity;
    spherical.phi = THREE.MathUtils.clamp(
      spherical.phi - deltaY * orbitSensitivity,
      MIN_PHI,
      MAX_PHI
    );
    spherical.makeSafe();

    offsetVec.setFromSpherical(spherical);
    camera.position.copy(orbitControls.target).add(offsetVec);
    camera.lookAt(orbitControls.target);
    return;
  }

  if (state === 'ZOOM') {
    if (deltaZoom === 0) return;

    // Abrir a pinça (deltaZoom > 0) aproxima a câmera (reduz o raio esférico);
    // fechar a pinça (deltaZoom < 0) afasta a câmera, acompanhando o limite do tabuleiro.
    const maxRadius = Math.max(MAX_RADIUS, (appState.gridSize || 16) * 2.4);
    offsetVec.copy(camera.position).sub(orbitControls.target);
    spherical.setFromVector3(offsetVec);

    spherical.radius = THREE.MathUtils.clamp(
      spherical.radius - deltaZoom * zoomSensitivity,
      MIN_RADIUS,
      maxRadius
    );

    offsetVec.setFromSpherical(spherical);
    camera.position.copy(orbitControls.target).add(offsetVec);
    return;
  }

  if (state === 'PAN') {
    if (deltaX === 0 && deltaY === 0) return;

    // Projeta os eixos locais right (+X) e forward (-Z) da câmera no plano horizontal XZ (y = 0)
    // para que o pan da palma siga sempre a orientação visual atual da tela.
    forwardXZ.set(0, 0, -1).applyQuaternion(camera.quaternion);
    forwardXZ.y = 0;
    if (forwardXZ.lengthSq() > 1e-6) {
      forwardXZ.normalize();
    } else {
      forwardXZ.set(0, 0, -1);
    }

    rightXZ.set(1, 0, 0).applyQuaternion(camera.quaternion);
    rightXZ.y = 0;
    if (rightXZ.lengthSq() > 1e-6) {
      rightXZ.normalize();
    } else {
      rightXZ.set(1, 0, 0);
    }

    // Movimento natural de arrastar o tabuleiro com a palma aberta
    panDelta
      .set(0, 0, 0)
      .addScaledVector(rightXZ, -deltaX * panSensitivity)
      .addScaledVector(forwardXZ, deltaY * panSensitivity);

    const halfGrid = (appState.gridSize || 16) / 2;
    prevTarget.copy(orbitControls.target);

    orbitControls.target.x = THREE.MathUtils.clamp(
      orbitControls.target.x + panDelta.x,
      -halfGrid,
      halfGrid
    );
    orbitControls.target.z = THREE.MathUtils.clamp(
      orbitControls.target.z + panDelta.z,
      -halfGrid,
      halfGrid
    );

    // Move a câmera exatamente pelo deslocamento efetivo após o clamp nas bordas do grid
    actualMove.copy(orbitControls.target).sub(prevTarget);
    camera.position.add(actualMove);
  }
}
