// Proceso aparte para la IA (Whisper, MMS, Piper y Kokoro).
// Así la pantalla nunca se congela mientras transcribe o genera voz.
const TF_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.1';
const ORT = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/';
const DS = 'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/';
const RH = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
const PIPER_URL = {
  'es_ES-sharvard-medium': DS + 'es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx',
  'es_ES-davefx-medium': DS + 'es/es_ES/davefx/medium/es_ES-davefx-medium.onnx',
  'es_MX-claude-high': DS + 'es/es_MX/claude/high/es_MX-claude-high.onnx',
  'es_MX-ald-medium': DS + 'es/es_MX/ald/medium/es_MX-ald-medium.onnx',
  'es_AR-daniela-high': RH + 'es/es_AR/daniela/high/es_AR-daniela-high.onnx',
};
// Voces Piper a 16 bits, alojadas con la app (voces/LEEME.md): pesan la mitad y suenan igual
const LOCAL_VOZ = new URL('voces/', self.location.href).href;
let F16 = null;
function f16to32(buf) {
  if (!F16) {
    F16 = new Float32Array(65536);
    for (let h = 0; h < 65536; h++) {
      const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
      F16[h] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
    }
  }
  const src = new Uint16Array(buf), out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = F16[src[i]];
  return out;
}
// .vfs = 'VFS1' + largo + JSON {n, r:[[posición, bytes]]} + el modelo sin pesos; se vuelven a poner en su sitio
function rebuildModel(vfs, w32) {
  const jl = new DataView(vfs.buffer, vfs.byteOffset + 4, 4).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(vfs.subarray(8, 8 + jl)));
  const skel = vfs.subarray(8 + jl), wb = new Uint8Array(w32.buffer), out = new Uint8Array(meta.n);
  let sp = 0, wp = 0, cur = 0;
  for (const [off, ln] of meta.r) {
    out.set(skel.subarray(sp, sp + off - cur), cur); sp += off - cur;
    out.set(wb.subarray(wp, wp + ln), off); wp += ln; cur = off + ln;
  }
  out.set(skel.subarray(sp), cur);
  return out;
}
const KOKORO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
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
  // Devuelve { text, chunks }: chunks = frases con sus tiempos [inicio, fin] (para párrafos y subtítulos)
  const pack = (r) => ({ text: r.text, chunks: (r.chunks || []).map(c => ({ t: c.text, s: c.timestamp?.[0] ?? null, e: c.timestamp?.[1] ?? null })) });
  try { return pack(await p(audio, opts)); }
  catch (e) {
    if (gpuBroken.has(model) || !self.navigator.gpu) throw e;
    console.warn('WebGPU falló al transcribir, uso CPU', e);
    gpuBroken.add(model);
    p = await getPipe('automatic-speech-recognition', model, P);
    return pack(await p(audio, opts));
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
  await ensurePhon(P);
  const url = PIPER_URL[id];
  if (!url) throw new Error('Voz desconocida');
  const cfg = JSON.parse(await (await fetchCached(url + '.json')).text());
  // Quien ya la descargó entera la sigue usando; si no, se baja la versión de 16 bits (la mitad) desde la propia app
  const old = await (await caches.open('vozflow-voces')).match(url);
  let model;
  if (old) model = await old.arrayBuffer();
  else {
    const skel = await fetchCached(LOCAL_VOZ + id + '.vfs');
    const w16 = await fetchCached(LOCAL_VOZ + id + '.w16', say('la voz'));
    P({ type: 'status', text: 'Preparando la voz…', busy: true });
    model = rebuildModel(new Uint8Array(await skel.arrayBuffer()), f16to32(await w16.arrayBuffer()));
  }
  P({ type: 'status', text: 'Preparando la voz…', busy: true });
  if (piperCur) { try { await piperCur.session.release(); } catch {} piperCur = null; }
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  P({ type: 'ready' });
  return (piperCur = { id, cfg, session });
}

async function ensurePhon(P) {
  if (phonUrls) return;
  const say = (what) => (loaded, total) => total && P({ type: 'dl', what, loaded, total });
  const wasm = await fetchCached(PHON + '.wasm', say('la pronunciación'));
  const data = await fetchCached(PHON + '.data', say('el diccionario de pronunciación'));
  phonUrls = { wasm: URL.createObjectURL(wasm), data: URL.createObjectURL(data) };
}

// El pronunciador se carga una sola vez (antes se recargaba en cada frase: 18 MB cada vez)
// Devuelve { phoneme_ids, phonemes } (los fonemas IPA de eSpeak, frase a frase)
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
  return JSON.parse(line);
}
async function phon(text, lang) {
  try { return await phonemize(text, lang); }
  catch (e) { phonMod = null; return phonemize(text, lang); } // si falla, se recrea
}

async function piper(id, spk, text, speed, P) {
  const v = await piperVoice(id, P), inf = v.cfg.inference;
  const ids = (await phon(text, v.cfg.espeak.voice)).phoneme_ids;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([ids.length], BigInt)),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale, inf.length_scale / (speed || 1), inf.noise_w])),
  };
  if (v.cfg.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(spk || 0)]));
  const { output } = await v.session.run(feeds);
  return { audio: output.data, rate: v.cfg.audio.sample_rate };
}

// ---------- Kokoro (voces en español: ef_dora, em_alex, em_santa) ----------
let kok = null;
const kokVoices = {};
async function kokoroLoad(P) {
  if (kok) return kok;
  const { StyleTextToSpeech2Model, AutoTokenizer } = await tf();
  await ensurePhon(P);
  P({ type: 'status', text: 'Preparando Kokoro…', busy: true });
  const files = {};
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      files[p.file] = [p.loaded, p.total];
      const [l, t] = Object.values(files).reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
      P({ type: 'dl', what: 'Kokoro', loaded: l, total: t });
    }
  };
  const [model, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(KOKORO, { dtype: 'q8', device: 'wasm', progress_callback }),
    AutoTokenizer.from_pretrained(KOKORO, { progress_callback }),
  ]);
  P({ type: 'ready' });
  return (kok = { model, tokenizer });
}
async function kokoroVoice(id, P) {
  if (kokVoices[id]) return kokVoices[id];
  const blob = await fetchCached(`https://huggingface.co/${KOKORO}/resolve/main/voices/${id}.bin`, (l, t) => t && P({ type: 'dl', what: 'la voz', loaded: l, total: t }));
  return (kokVoices[id] = new Float32Array(await blob.arrayBuffer()));
}
async function kokoro(id, text, speed, P) {
  const { model, tokenizer } = await kokoroLoad(P);
  const voice = await kokoroVoice(id, P);
  const { Tensor } = await tf();
  // Fonemas en español con eSpeak (el mismo pronunciador de Piper), tal cual: Kokoro los conoce todos
  const r = await phon(text, 'es');
  // Mismas equivalencias que usa Kokoro con eSpeak (diptongos y africadas en un solo símbolo)
  let phonemes = (Array.isArray(r.phonemes) ? r.phonemes.join(' ') : r.phonemes).trim();
  for (const [a, b] of [['aɪ', 'I'], ['aʊ', 'W'], ['eɪ', 'A'], ['oʊ', 'O'], ['ɔɪ', 'Y'], ['tʃ', 'ʧ'], ['dʒ', 'ʤ'], ['ts', 'ʦ'], ['dz', 'ʣ']]) phonemes = phonemes.split(a).join(b);
  phonemes = phonemes.replace(/([.!?;:,])(?=\S)/g, '$1 ');
  const { input_ids } = tokenizer(phonemes, { truncation: true });
  const n = input_ids.dims.at(-1);
  const off = 256 * Math.min(Math.max(n - 2, 0), 509);
  const { waveform } = await model({
    input_ids,
    style: new Tensor('float32', voice.slice(off, off + 256), [1, 256]),
    speed: new Tensor('float32', [speed || 1], [1]),
  });
  return { audio: waveform.data, rate: 24000 };
}

// ---------- Mensajes ----------
const API = {
  info: async () => ({ isolated: self.crossOriginIsolated, threads: THREADS, gpu: !!self.navigator.gpu }),
  asr: (model, audio, opts, P) => asr(model, audio, opts, P),
  // Deja el modelo listo en memoria antes de que se pida (se usa mientras el usuario elige)
  warmAsr: async (model, P) => { await getPipe('automatic-speech-recognition', model, P); },
  loadVoice: async (kind, id, P) => {
    if (kind === 'piper') await piperVoice(id, P);
    else if (kind === 'kokoro') { await kokoroLoad(P); await kokoroVoice(id, P); }
    else await getPipe('text-to-speech', id, P);
  },
  tts: (kind, id, spk, text, speed, P) => kind === 'piper' ? piper(id, spk, text, speed, P) : kind === 'kokoro' ? kokoro(id, text, speed, P) : mms(id, text, P),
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
