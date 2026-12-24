import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

export function findDiagramChrome() {
  const configured = process.env.DIAGRAM_CHROME_PATH;
  if (configured) {
    if (!existsSync(configured)) throw new Error('DIAGRAM_CHROME_PATH does not exist');
    return configured;
  }
  const installed = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  if (process.platform === 'win32' && existsSync(installed)) return installed;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  throw new Error('Install Playwright Chromium or set DIAGRAM_CHROME_PATH');
}

export async function createDiagramChromeProfile() {
  const base = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(base, 'flavorinsight-diagram-'));
  return {
    profile,
    async dispose() {
      const resolved = await realpath(profile).catch(() => null);
      if (resolved !== profile || path.dirname(resolved) !== base) return;
      await rm(resolved, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 });
    },
  };
}
