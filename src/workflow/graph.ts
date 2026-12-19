import { join } from 'node:path';
import {
  FileOmegaDurableTaskJournalStore,
  createOmega,
  defineWorkflow,
  tool,
  toolStep,
  type AgentWorkflowStreamEvent,
} from '@future-agi/omega-core';
import { now, type Job } from '../config.ts';
import { Store } from '../storage/store.ts';
import {
  budget,
  sentinel,
  detective,
  engineer,
  guardian,
  reporter,
  stop,
} from '../agents/roles.ts';
export async function runJob(s: Store, id: string) {
  const j = s.get(id);
  if (j.stage === 'REPORTED') return;
  const cp = s.checkpoint(id);
  if (j.started) {
    j.recoveries++;
    s.save(j);
    s.event(id, 'RESUMED', 'Resuming ' + (cp?.id || 'unfinished discovery'));
  } else {
    j.started = now();
    s.save(j);
  }
  const role = (name: string, fn: (s: Store, j: Job) => Promise<unknown>) =>
    toolStep(
      name,
      tool({
        name,
        annotations: { idempotent: true },
        description: 'NightGuard ' + name,
        inputSchema: {},
        execute: async () => {
          if (!j.outcome || name === 'reporter') {
            try {
              if (!j.outcome) budget(j, s.cfg);
              await fn(s, j);
            } catch (e) {
              stop(s, j, 'blocked', (e as Error).message);
            }
          }
          return { stage: j.stage };
        },
      }),
      { arguments: {} },
    );
  const workflow = defineWorkflow({
    id: 'nightguard-v1-attempts-' + s.cfg.attempts,
    name: 'NightGuard repair shift',
    steps: [
      role('sentinel', sentinel),
      role('detective', detective),
      ...Array.from({ length: s.cfg.attempts }, (_, i) => [
        role('engineer_' + (i + 1), (s, j) => engineer(s, j, i + 1)),
        role('guardian_' + (i + 1), (s, j) => guardian(s, j, i + 1)),
      ]).flat(),
      role('reporter', reporter),
    ],
  });
  const journal = new FileOmegaDurableTaskJournalStore(join(s.cfg.state, 'omega', id + '.jsonl'));
  const app = createOmega({ journal: { store: journal, runId: id } });
  const options = {
    maxConcurrency: 1,
    onEvent: async (e: AgentWorkflowStreamEvent) => {
      if (e.kind === 'workflow.checkpointed' && e.checkpoint) s.saveCheckpoint(id, e.checkpoint);
    },
  };
  const input = { jobId: id };
  const out =
    cp && cp.phase !== 'finished'
      ? await app.resumeWorkflow(workflow, input, { ...options, checkpoint: cp })
      : await app.runWorkflow(workflow, input, options);
  if (out.status !== 'succeeded' && j.stage !== 'REPORTED')
    stop(s, j, 'failed', 'Omega workflow ended ' + out.status);
  if (j.stage !== 'REPORTED' && j.outcome) await reporter(s, j);
}
