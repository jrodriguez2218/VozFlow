# Voces Piper (versión de 16 bits)

Estas voces son las de [Piper](https://github.com/rhasspy/piper) (`rhasspy/piper-voices`) con los pesos
guardados en 16 bits para que se descarguen en la mitad de tiempo. El sonido es el mismo.
`*.onnx` es la estructura del modelo y `*.w16` sus pesos; la app los convierte a 32 bits al cargarlos.

| Voz | Datos de entrenamiento | Licencia |
|---|---|---|
| es_ES-sharvard-medium | Sharvard corpus (University of Edinburgh) | CC BY 3.0 |
| es_ES-davefx-medium | OHF-Voice voice-datasets | CC0 |
| es_MX-claude-high | HirCoir / Piper-TTS-Spanish | Apache-2.0 |
| es_MX-ald-medium | rmcpantoja / Ald Mexican Spanish speech dataset | Unlicense |
| es_AR-daniela-high | OpenSLR 61 | CC BY-SA 4.0 (esta versión se comparte con la misma licencia) |

Créditos completos en cada `MODEL_CARD` de https://huggingface.co/rhasspy/piper-voices
