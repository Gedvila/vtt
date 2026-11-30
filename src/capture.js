/**
 * Módulo de captura de vídeo:
 * - Solicita acesso à webcam em 320x240 imediatamente ao inicializar
 * - Fallback limpo sem exceções não tratadas caso a câmera seja negada ou ausente
 * - Desenho espelhado horizontalmente para correspondência intuitiva na tela
 */

/**
 * Encerra tracks de mídia ativos associados ao elemento de vídeo.
 */
export function stopCapture(videoElement) {
  if (!videoElement) return;

  const stream = videoElement.srcObject;
  if (stream && typeof stream.getTracks === 'function') {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  }
  videoElement.srcObject = null;
}

function formatWebcamError(error) {
  if (!error) return 'Não foi possível acessar a câmera.';

  switch (error.name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Permissão da câmera negada. O editor segue funcionando via mouse e teclado.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nenhuma câmera encontrada neste dispositivo.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'A câmera está em uso por outro aplicativo.';
    case 'OverconstrainedError':
      return 'Resolução solicitada não suportada pela câmera.';
    default:
      return error.message || 'Falha ao inicializar a câmera.';
  }
}

/**
 * Solicita acesso à webcam em 320x240 sem lançar exceções não tratadas em caso de falha.
 * Retorna Promise<{ ok: boolean, error: string | null }>.
 */
export async function initWebcam(videoElement, width = 320, height = 240) {
  if (!videoElement) {
    return { ok: false, error: 'Elemento de vídeo inválido.' };
  }

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return {
      ok: false,
      error: 'Acesso à câmera indisponível neste navegador (use localhost ou HTTPS).'
    };
  }

  stopCapture(videoElement);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: width },
        height: { ideal: height },
        facingMode: 'user'
      },
      audio: false
    });

    videoElement.muted = true;
    videoElement.playsInline = true;
    videoElement.autoplay = true;
    videoElement.srcObject = stream;

    if (videoElement.readyState < 1) {
      await new Promise((resolve) => {
        const onMetadata = () => {
          videoElement.removeEventListener('loadedmetadata', onMetadata);
          resolve();
        };
        videoElement.addEventListener('loadedmetadata', onMetadata);
      });
    }

    await videoElement.play();

    return { ok: true, error: null };
  } catch (error) {
    stopCapture(videoElement);
    return {
      ok: false,
      error: formatWebcamError(error)
    };
  }
}

/**
 * Desenha o frame atual da câmera no canvas espelhado horizontalmente
 * (ctx.translate(w, 0); ctx.scale(-1, 1)), garantindo correspondência intuitiva
 * entre os movimentos da mão e a tela.
 * Retorna false caso o vídeo ainda não possua frame decodificado (readyState < 2).
 */
export function drawMirroredFrame(videoElement, targetCanvas) {
  if (!videoElement || !targetCanvas) return false;
  if (videoElement.readyState < 2 || videoElement.videoWidth === 0 || videoElement.videoHeight === 0) {
    return false;
  }

  const ctx = targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;

  const w = targetCanvas.width;
  const h = targetCanvas.height;

  ctx.save();
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(videoElement, 0, 0, w, h);
  ctx.restore();

  return true;
}
