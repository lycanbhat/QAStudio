/**
 * Raw screencast frame stream (hand-written: tauri-specta cannot type raw channels).
 * Each message is one wire frame: [u32 header len][JSON FrameHeader][JPEG].
 */
import { Channel, invoke } from '@tauri-apps/api/core';

export async function subscribeFrames(onFrame: (data: ArrayBuffer) => void): Promise<() => void> {
  let active = true;
  const channel = new Channel<ArrayBuffer>((data) => {
    if (active) onFrame(data);
  });
  await invoke('preview_subscribe', { channel });
  return () => {
    active = false;
  };
}
