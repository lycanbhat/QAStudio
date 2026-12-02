/** Send test cases and run results to TestRail. */
import { openUrl } from '@tauri-apps/plugin-opener';
import { commands, errorMessage } from '@/ipc';
import { log, reloadProject } from '@/run/actions';
import { useEvidence } from '@/evidence/store';

export async function sendCasesToTestRail(ids: string[]): Promise<void> {
  if (!ids.length) return;
  log('info', `Sending ${ids.length} test case(s) to TestRail…`);
  try {
    const r = await commands.testrailSendCases(ids);
    log(
      r.failed.length ? 'warn' : 'info',
      `TestRail: ${r.created} created, ${r.updated} updated${r.failed.length ? `, ${r.failed.length} failed` : ''}.`,
    );
    for (const f of r.failed) log('error', `TestRail: ${f}`);
    if (r.created) await reloadProject(); // new case ids were saved in the tests
  } catch (e) {
    const msg = errorMessage(e);
    log('error', `TestRail: ${msg}`);
    if (msg.includes('Set up TestRail') || msg.includes('TestRail address')) {
      useEvidence.getState().openIntegrations(true);
    }
  }
}

export async function sendRunToTestRail(runId: string): Promise<void> {
  log('info', 'Sending run results to TestRail…');
  try {
    const r = await commands.testrailSendRun(runId);
    log('info', `TestRail run R${r.runId}: ${r.sent} result(s) sent. ${r.url}`);
    if (r.unlinked.length) {
      log('warn', `Not in TestRail yet (send the test cases first): ${r.unlinked.join(', ')}`);
    }
    void openUrl(r.url).catch(() => undefined);
  } catch (e) {
    log('error', `TestRail: ${errorMessage(e)}`);
  }
}
