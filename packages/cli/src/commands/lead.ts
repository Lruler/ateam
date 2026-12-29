import { LeadSubmissionPayloadSchema } from '@ateam/host';
import { CliError } from '../errors.js';
import { flagString } from '../parse.js';
import { decodeStdinUtf8, readAllStdin } from '../stdin.js';
import { requireAddressBeforeSideEffects } from '../target-flag.js';
import type { Command } from './index.js';
import { runtimeIntentScope, sendViaDaemon } from './message.js';

function invalidSubmission(message: string): CliError {
  return new CliError({ code: 'validation_error', message, retriable: false });
}

const submit: Command = {
  verb: 'submit',
  summary: 'Submit a Lead plan or ask one clarification question.',
  help: `ateam lead submit --target <source-thread> --planning-delivery-id <id>

Copy the target and delivery id from the current Lead planning request.
Pipe one JSON object with assignments and optional summary, or clarification.

Give each step a unique step_id. Use depends_on to list prerequisite step IDs.
A member can own several steps. Set independent_review for separate review. A dependent task starts after each input is reported and done.
  {"assignments":[{"step_id":"check","agent_id":"<worker>","title":"Review the change"},{"step_id":"summary","agent_id":"<lead>","title":"Summarize findings","depends_on":["check"]}]}
  {"clarification":"Which project should we use?"}`,
  flags: ['target', 'planning-delivery-id'],
  async run({ env, client, args }) {
    const target = requireAddressBeforeSideEffects(flagString(args, 'target'), env, {
      command: 'ateam lead submit',
      because: 'Lead plans belong to the source thread.',
    });
    const deliveryId = flagString(args, 'planning-delivery-id')?.trim();
    if (!deliveryId) {
      throw invalidSubmission(
        'Pass --planning-delivery-id from the current Lead planning request.',
      );
    }
    if (process.stdin.isTTY) throw invalidSubmission('Pipe the Lead submission JSON on stdin.');
    const content = decodeStdinUtf8(await readAllStdin(256 * 1024), 'Lead submission');
    let submission: unknown;
    try {
      submission = JSON.parse(content);
    } catch {
      throw invalidSubmission('The Lead submission must be one JSON object.');
    }
    if (!submission || typeof submission !== 'object' || Array.isArray(submission)) {
      throw invalidSubmission('The Lead submission must be one JSON object.');
    }
    const {
      target: _target,
      planning_delivery_id: _delivery,
      ...payload
    } = submission as Record<string, unknown>;
    const plan = LeadSubmissionPayloadSchema.safeParse(payload);
    if (!plan.success) {
      throw invalidSubmission(
        'Provide assignments with an optional summary, or one clarification.',
      );
    }
    if (env.daemonSocketPath) {
      return sendViaDaemon(env.daemonSocketPath, {
        runtime_scope: runtimeIntentScope(env),
        agent_id: env.agentId,
        content: '',
        target,
        lead_submission: { planning_delivery_id: deliveryId, plan: plan.data },
      });
    }
    return client.submitLead({ ...plan.data, target, planning_delivery_id: deliveryId });
  },
};

export const leadCommands = [submit] as const;
