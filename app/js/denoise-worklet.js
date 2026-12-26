// Starke Geräuschunterdrückung, läuft im Ton-Thread (mic.js startet sie).
// RNNoise ist ein kleines neuronales Netz, das nur Stimme durchlässt. Es rechnet immer 10 ms auf einmal, dadurch kommt der Ton rund 20 ms später.
const N = 480;       // 10 ms bei 48 kHz
const QUIET = 0.1;   // so leise ist es zwischen den Wörtern (20 dB weniger): Dann hört man auch das Klicken nicht mehr, das der Filter übrig lässt
const HOLD = 30;     // erst 0,3 s nach dem letzten Wort leise machen, sonst fehlen Wortenden

registerProcessor('nyx-denoise', class extends AudioWorkletProcessor {
  constructor({ processorOptions: { wasm } }) {
    super();
    const x = this.x = new WebAssembly.Instance(wasm, {
      env: { __assert_fail() { throw new Error('RNNoise'); }, emscripten_resize_heap: () => 0 },
      wasi_snapshot_preview1: { fd_write: () => 0 },
    }).exports;
    x.emscripten_stack_init(); x.__wasm_call_ctors();
    this.net = x.rnnoise_create(0);
    this.at = x.malloc(N * 4);
    if (!this.net || !this.at || x.rnnoise_get_frame_size() !== N) throw new Error('RNNoise');
    this.buf = new Float32Array(x.memory.buffer, this.at, N);
    this.in = new Float32Array(N); this.out = new Float32Array(N);
    this.i = 0; this.open = 0; this.gain = QUIET;
    this.on = true; this.port.onmessage = e => { this.on = e.data; };
    this.port.postMessage('ok');
  }
  process([[mic]], [[out]]) {
    if (!this.on) return true; // stumm: Stille, ohne zu rechnen
    for (let i = 0; i < out.length; i++) {
      this.in[this.i] = mic ? mic[i] * 32768 : 0; // RNNoise will Werte wie bei 16 Bit
      out[i] = this.out[this.i];
      if (++this.i === N) { this.i = 0; this.clean(); }
    }
    return true;
  }
  clean() {
    this.buf.set(this.in);
    const voice = this.x.rnnoise_process_frame(this.net, this.at, this.at); // wie sicher ist da eine Stimme (0 bis 1)?
    if (voice > (this.open ? 0.25 : 0.4)) this.open = HOLD; else if (this.open) this.open--;
    const to = this.open ? 1 : QUIET, step = this.open ? 1 / 240 : 1 / 7200; // in 5 ms auf, in 150 ms zu
    for (let i = 0; i < N; i++) {
      this.gain = this.gain < to ? Math.min(to, this.gain + step) : Math.max(to, this.gain - step);
      this.out[i] = this.buf[i] / 32768 * this.gain;
    }
  }
});
