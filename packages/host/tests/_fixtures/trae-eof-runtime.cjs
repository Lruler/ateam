// TRAE exec reads piped stdin to EOF even when a prompt is provided in argv.
// Keep the turn open over a test-only IPC channel so the test can attempt a
// second delivery before allowing the one-shot process to complete.
const prompt = process.argv.at(-1);
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
let initialized = false;

process.stdin.on('end', () => {
  initialized = true;
  emit({ type: 'thread.started', thread_id: 'trae-eof-session' });
  emit({ type: 'turn.started' });
});
process.stdin.resume();

process.on('message', (message) => {
  if (message !== 'finish' || !initialized) return;
  emit({
    type: 'item.completed',
    item: { id: 'reply', type: 'agent_message', text: prompt },
  });
  emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  process.disconnect();
});
