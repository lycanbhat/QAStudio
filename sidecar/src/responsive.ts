import type { ResponsiveShot, ResponsiveViewport } from '@qastudio/protocol';
import type { Session } from './session.ts';

export async function captureResponsive(
  session: Session,
  viewports: ResponsiveViewport[],
  fullPage = false,
): Promise<ResponsiveShot[]> {
  const prev = session.page.viewportSize();
  const shots: ResponsiveShot[] = [];
  try {
    for (const vp of viewports) {
      await session.page.setViewportSize({ width: vp.width, height: vp.height });
      await new Promise((r) => setTimeout(r, 120));
      const buf = await session.page.screenshot({ fullPage });
      shots.push({
        name: vp.name,
        width: vp.width,
        height: vp.height,
        dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
      });
    }
  } finally {
    if (prev) {
      await session.setViewport(prev).catch(() => undefined);
    }
  }
  return shots;
}
