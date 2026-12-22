// worker.js - runs worker.wasm on its own thread. The page sends a job, and the worker sends the bytes of the result back.
const ready = (async () => {
  const module = await WebAssembly.compileStreaming(fetch('worker.wasm?v=d11e1fdb6b'));
  // The program needs a few system functions (for example "the memory has grown"). Here they do nothing
  // and answer with an error number.
  const imports = {};
  for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 8;
  const { exports } = await WebAssembly.instantiate(module, imports);
  exports._initialize?.();
  return exports;
})();
ready.catch(e => postMessage({ error: String(e) }));

onmessage = async ({ data: job }) => {
  const wasm = await ready;
  wasm.job(...job, ...Array(10 - job.length).fill(0));
  const at = wasm.result();
  const bytes = wasm.memory.buffer.slice(at, at + wasm.resultSize());
  postMessage({ job, bytes }, [bytes]);        // the second list moves the bytes: no copy
};
