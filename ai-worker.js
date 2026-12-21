// Proceso aparte para la IA (Whisper, MMS y Piper).
// Así la pantalla nunca se congela mientras transcribe o genera voz.
const TF_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.1';
const ORT = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/';
const PIPER_HF = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/';
const PIPER_PATH = {
  'es_ES-sharvard-medium': 'es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx',
  'es_ES-davefx-medium': 'es/es_ES/davefx/medium/es_ES-davefx-medium.onnx',
  'es_MX-claude-high': 'es/es_MX/claude/high/es_MX-claude-high.onnx',
  'es_MX-ald-medium': 'es/es_MX/ald/medium/es_MX-ald-medium.onnx',
};
const PHON = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const PHON_JS = 'https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/dist/piper-o91UDS6e.js';
// Con aislamiento (cabeceras del service worker) se pueden usar varios núcleos
const THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)) : 1;

// ---------- Utilidades ----------
async function fetchCached(url, onProg) {
  const c = await caches.open('vozflow-voces');
  const hit = await c.match(url);
  if (hit) return hit.blob();
  const r = await fetch(url);
  if (!r.ok) throw new Error('No se pudo descargar (' + r.status + ')');
  const total = +r.headers.get('content-length') || 0, reader = r.body.getReader(), parts = [];
  let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProg && onProg(got, total); }
  const blob = new Blob(parts);
  try { await c.put(url, new Response(blob)); } catch (e) { console.warn('No se pudo guardar en caché', e); }
  return blob;
}

// ---------- transformers.js (Whisper y MMS) ----------
let TF = null;
const pipes = {}, gpuBroken = new Set();
async function tf() {
  if (!TF) {
    TF = await import(TF_URL);
    TF.env.allowLocalModels = false;
    TF.env.backends.onnx.wasm.numThreads = THREADS;
  }
  return TF;
}
async function getPipe(task, model, P) {
  const isAsr = task === 'automatic-speech-recognition';
  const useGpu = isAsr && !!self.navigator.gpu && !gpuBroken.has(model);
  const key = task + model + (useGpu ? ':gpu' : ':cpu');
  if (pipes[key]) return pipes[key];
  const { pipeline } = await tf();
  P({ type: 'status', text: 'Preparando el modelo…', busy: true });
  const files = {};
  const opts = {
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        const [l, t] = Object.values(files).reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
        P({ type: 'dl', what: 'el modelo', loaded: l, total: t });
      }
    },
  };
  let pipe = null, onGpu = false;
  if (useGpu) {
    try {
      // q4 en el decodificador favorece los bucles: fp16 (o fp32 si la GPU no lo admite)
      const adapter = await navigator.gpu.requestAdapter();
      const f16 = adapter?.features.has('shader-f16');
      pipe = await pipeline(task, model, { ...opts, device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: f16 ? 'fp16' : 'fp32' } });
      onGpu = true;
    } catch (e) { console.warn('WebGPU no disponible, uso CPU', e); gpuBroken.add(model); }
  }
  if (!pipe) pipe = await pipeline(task, model, { ...opts, dtype: isAsr ? 'q8' : undefined });
  P({ type: 'ready' });
  return (pipes[task + model + (onGpu ? ':gpu' : ':cpu')] = pipe);
}

async function asr(model, audio, opts, P) {
  let p = await getPipe('automatic-speech-recognition', model, P);
  try { return (await p(audio, opts)).text; }
  catch (e) {
    if (gpuBroken.has(model) || !self.navigator.gpu) throw e;
    console.warn('WebGPU falló al transcribir, uso CPU', e);
    gpuBroken.add(model);
    p = await getPipe('automatic-speech-recognition', model, P);
    return (await p(audio, opts)).text;
  }
}

async function mms(model, text, P) {
  const p = await getPipe('text-to-speech', model, P);
  const out = await p(text);
  return { audio: out.audio, rate: out.sampling_rate };
}

// ---------- Piper ----------
let ortReady = false, phonUrls = null, phonMod = null, phonResolve = null, piperCur = null;
function ensureOrt() {
  if (ortReady) return;
  importScripts(ORT + 'ort.min.js');
  ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = THREADS;
  ortReady = true;
}
async function piperVoice(id, P) {
  if (piperCur?.id === id) return piperCur;
  ensureOrt();
  const say = (what) => (loaded, total) => total && P({ type: 'dl', what, loaded, total });
  if (!phonUrls) {
    const wasm = await fetchCached(PHON + '.wasm', say('la pronunciación'));
    const data = await fetchCached(PHON + '.data', say('el diccionario de pronunciación'));
    phonUrls = { wasm: URL.createObjectURL(wasm), data: URL.createObjectURL(data) };
  }
  const path = PIPER_PATH[id];
  if (!path) throw new Error('Voz desconocida');
  const cfg = JSON.parse(await (await fetchCached(PIPER_HF + path + '.json')).text());
  const model = await fetchCached(PIPER_HF + path, say('la voz'));
  P({ type: 'status', text: 'Preparando la voz…', busy: true });
  if (piperCur) { try { await piperCur.session.release(); } catch {} piperCur = null; }
  const session = await ort.InferenceSession.create(await model.arrayBuffer(), { executionProviders: ['wasm'] });
  P({ type: 'ready' });
  return (piperCur = { id, cfg, session });
}

// El pronunciador se carga una sola vez (antes se recargaba en cada frase: 18 MB cada vez)
async function phonemize(text, lang) {
  const input = ['-l', lang, '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data'];
  if (!phonMod) {
    const { createPiperPhonemize } = await import(PHON_JS);
    phonMod = await createPiperPhonemize({
      print: (d) => phonResolve && phonResolve(d),
      printErr: (m) => console.warn(m),
      locateFile: (u) => u.endsWith('.wasm') ? phonUrls.wasm : u.endsWith('.data') ? phonUrls.data : u,
    });
  }
  const line = await new Promise((resolve, reject) => {
    phonResolve = resolve;
    try { phonMod.callMain(input); } catch (e) { reject(e); }
  });
  phonResolve = null;
  return JSON.parse(line).phoneme_ids;
}

async function piper(id, spk, text, speed, P) {
  const v = await piperVoice(id, P), inf = v.cfg.inference;
  let ids;
  try { ids = await phonemize(text, v.cfg.espeak.voice); }
  catch (e) { phonMod = null; ids = await phonemize(text, v.cfg.espeak.voice); } // si falla, se recrea
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([ids.length], BigInt)),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / (speed || 1), inf.noise_w])),
  };
  if (v.cfg.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(spk || 0)]));
  const { output } = await v.session.run(feeds);
  return { audio: output.data, rate: v.cfg.audio.sample_rate };
}

// ---------- Mensajes ----------
const API = {
  info: async () => ({ isolated: self.crossOriginIsolated, threads: THREADS, gpu: !!self.navigator.gpu }),
  asr: (model, audio, opts, P) => asr(model, audio, opts, P),
  loadVoice: async (kind, id, P) => { if (kind === 'piper') await piperVoice(id, P); else await getPipe('text-to-speech', id, P); },
  tts: (kind, id, spk, text, speed, P) => kind === 'piper' ? piper(id, spk, text, speed, P) : mms(id, text, P),
};
let chain = Promise.resolve(); // una tarea de IA a la vez
self.onmessage = ({ data: { id, fn, args } }) => {
  chain = chain.then(async () => {
    const P = (progress) => self.postMessage({ id, progress });
    try {
      const result = await API[fn](...args, P);
      if (result?.audio) result.audio = new Float32Array(result.audio); // copia propia (puede venir de memoria compartida)
      const transfer = result?.audio ? [result.audio.buffer] : [];
      self.postMessage({ id, result }, transfer);
    } catch (e) {
      console.error(e);
      self.postMessage({ id, error: e?.message || String(e) });
    }
  });
};
