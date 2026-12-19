/**
 * Captura de um frame da câmera ou da tela para o Modo Live.
 *
 * O backend ainda não tem transporte de vídeo ao vivo (WebRTC); o que existe
 * é o pipeline multimodal de imagens. Então capturamos um frame, enviamos
 * como anexo para `/voice/converse` e o assistente responde sobre a imagem.
 */

export type CaptureSource = 'camera' | 'screen';

export interface CapturedFrame {
  name: string;
  mimeType: string;
  base64: string;
  kind: 'camera_photo' | 'screen_capture';
}

export function isCaptureSupported(source: CaptureSource): boolean {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) return false;
  return source === 'camera'
    ? typeof navigator.mediaDevices.getUserMedia === 'function'
    : typeof navigator.mediaDevices.getDisplayMedia === 'function';
}

/** Abre câmera/tela, extrai um frame JPEG e encerra as tracks. */
export async function captureFrame(source: CaptureSource): Promise<CapturedFrame> {
  const stream =
    source === 'camera'
      ? await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        })
      : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });

  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tempo esgotado ao ler o vídeo')), 8000);
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error('não foi possível ler o vídeo'));
      };
      void video.play().catch(() => undefined);
    });

    // Um instante a mais garante frame válido em câmeras lentas.
    await new Promise((resolve) => setTimeout(resolve, 250));

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('canvas 2D indisponível');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.split('base64,')[1] || '';
    if (!base64) throw new Error('frame vazio');

    return {
      name: `${source === 'camera' ? 'camera' : 'tela'}_${Date.now()}.jpg`,
      mimeType: 'image/jpeg',
      base64,
      kind: source === 'camera' ? 'camera_photo' : 'screen_capture',
    };
  } finally {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // track já encerrada
      }
    });
  }
}
