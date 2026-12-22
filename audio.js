// audio.js - runs audio.wasm on the sound thread of the browser ("AudioWorklet").
// The browser asks for 128 samples at a time. The game sends the state of the street once for each picture.
registerProcessor('street-sound', class extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const module = new WebAssembly.Module(processorOptions.wasm);
    const imports = {};
    for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 8;
    this.wasm = new WebAssembly.Instance(module, imports).exports;
    this.wasm._initialize?.();
    this.wasm.start(sampleRate);
    this.test = processorOptions.test;                       // a test wants to know which recorded sounds the game used
    this.port.onmessage = ({ data }) => {
      new Uint8Array(this.wasm.memory.buffer).set(data, this.wasm.frame());
      this.wasm.push();
      if (this.test) this.port.postMessage([this.wasm.clips(), this.wasm.recorded()]);
    };
  }
  process(inputs, [[left, right]]) {
    const at = this.wasm.render(left.length);
    const s = new Float32Array(this.wasm.memory.buffer, at, left.length * 2);
    for (let i = 0; i < left.length; i++) { left[i] = s[i * 2]; if (right) right[i] = s[i * 2 + 1]; }
    return true;                               // keep running
  }
});
