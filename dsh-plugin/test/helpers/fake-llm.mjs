// Minimal injected `llm.stream` fake for analysis tests.
// It records each request synchronously and yields chunks from an async
// generator so tests can drive text-delta / finish / failure sequences.

export function fakeLlm(chunks = [], { error = null } = {}) {
  const requests = [];
  return {
    requests,
    stream(request) {
      requests.push(request);
      return (async function* () {
        if (error) throw error;
        for (const chunk of chunks) {
          if (chunk instanceof Error) throw chunk;
          if (typeof chunk === 'string') yield { type: 'text-delta', text: chunk };
          else yield chunk;
        }
      })();
    },
  };
}

// Convenience for analyzeRecord tests: one text answer split into small deltas
// followed by a successful finish chunk.
export function fakeTextLlm(text, { chunkSize = 16, reason = { kind: 'stop' } } = {}) {
  const chunks = [];
  for (let i = 0; i < text.length; i += chunkSize) {
    chunks.push({ type: 'text-delta', text: text.slice(i, i + chunkSize) });
  }
  chunks.push({ type: 'finish', reason });
  return fakeLlm(chunks);
}
