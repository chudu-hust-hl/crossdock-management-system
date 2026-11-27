import { Injectable } from '@angular/core';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';

/** The rear camera of a phone or tablet; a laptop uses the camera it has. */
const REAR_CAMERA: MediaStreamConstraints = {
  video: { facingMode: 'environment' },
  audio: false,
};

/**
 * The one camera of the dock work page: either the barcode reader or the photo
 * camera, never both. Opening one stops the other, and `stop()` ends every track.
 */
@Injectable({ providedIn: 'root' })
export class DockCamera {
  private stream: MediaStream | null = null;
  private controls: IScannerControls | null = null;
  /** Increased by every stop, so a camera that finishes opening afterwards is closed. */
  private generation = 0;

  /** Shows the camera in `video` and calls `onCode` with each decoded barcode. */
  async scanBarcodes(video: HTMLVideoElement, onCode: (code: string) => void): Promise<void> {
    const stream = await this.open();
    if (!stream) {
      return;
    }
    const controls = await new BrowserMultiFormatReader().decodeFromStream(
      stream,
      video,
      (result) => {
        if (result) {
          onCode(result.getText());
        }
      },
    );
    if (this.stream !== stream) {
      controls.stop();
      return;
    }
    this.controls = controls;
  }

  /** Shows the camera in `video` for a photo. */
  async showPhotoCamera(video: HTMLVideoElement): Promise<void> {
    const stream = await this.open();
    if (!stream) {
      return;
    }
    video.srcObject = stream;
    await video.play();
  }

  /** The current frame of `video` as a JPEG. */
  capture(video: HTMLVideoElement): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('The camera gave no picture.'))),
        'image/jpeg',
        0.9,
      ),
    );
  }

  /** Stops the barcode reader and every camera track. */
  stop(): void {
    this.generation++;
    this.controls?.stop();
    this.controls = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }

  /** Stops the current camera, then opens the rear one. `null` if stopped meanwhile. */
  private async open(): Promise<MediaStream | null> {
    this.stop();
    const generation = this.generation;
    const stream = await navigator.mediaDevices.getUserMedia(REAR_CAMERA);
    if (generation !== this.generation) {
      stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    this.stream = stream;
    return stream;
  }
}
