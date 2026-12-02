import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TakePhoto, cameraErrorMessage } from './TakePhoto';

/** A computer: no touch screen, so the webcam window is used. */
function fakeWebcam(getUserMedia: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(getUserMedia),
      enumerateDevices: vi.fn(async () => [
        { kind: 'videoinput', deviceId: 'cam1', label: 'Webcam', groupId: '' },
      ]),
    },
  });
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
    configurable: true,
    get: () => 640,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
    configurable: true,
    get: () => 480,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(new Blob([new Uint8Array(500)], { type: 'image/jpeg' }));
  });
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('Taking a photo of a bill on a computer', () => {
  it('shows the button on computers too, and hands over the webcam photo', async () => {
    const stop = vi.fn();
    fakeWebcam(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream);
    const onFile = vi.fn();
    render(<TakePhoto onFile={onFile} label="Take a photo of the bill" />);

    await userEvent.click(screen.getByRole('button', { name: 'Take a photo of the bill' }));
    expect(screen.getByRole('dialog', { name: 'Take a photo of the bill' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Capture' }));
    expect(screen.getByRole('img', { name: 'Photo of the bill' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retake' }));
    await userEvent.click(screen.getByRole('button', { name: 'Capture' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use photo' }));

    expect(onFile).toHaveBeenCalledTimes(1);
    const file = onFile.mock.calls[0]?.[0] as File;
    expect(file.type).toBe('image/jpeg');
    expect(file.name).toMatch(/^bill-\d{8}-\d{6}\.jpg$/);
    expect(stop).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('explains when the camera is blocked', async () => {
    fakeWebcam(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    render(<TakePhoto onFile={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Take a photo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Camera access was blocked/);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('names the usual reasons in plain words', () => {
    expect(cameraErrorMessage(new DOMException('x', 'NotFoundError'))).toMatch(/No camera/);
    expect(cameraErrorMessage(new DOMException('x', 'NotReadableError'))).toMatch(/busy/);
  });
});
