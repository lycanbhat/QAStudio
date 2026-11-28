import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { inTauri } from '@/ipc';

export const AUTHOR = 'Akshay Bhat';
export const AUTHOR_URL = 'https://akshaybhat.online';

/** Opens the author's website in the system browser (a plain link outside Tauri). */
export function openAuthorSite() {
  if (inTauri()) void openUrl(AUTHOR_URL).catch(() => undefined);
  else window.open(AUTHOR_URL, '_blank', 'noopener');
}

/** The app version from the bundle (null outside Tauri). */
export function useAppVersion() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!inTauri()) return;
    void getVersion()
      .then(setVersion)
      .catch(() => undefined);
  }, []);
  return version;
}
