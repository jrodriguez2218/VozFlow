# VozFlow

App web instalable (PWA) para pasar audio a texto, texto a voz y crear audiolibros. Todo se procesa en tu propio equipo: tus audios, textos y libros no se envían a ningún servidor.

- **Audio → Texto**: transcribe archivos de audio o grabaciones del micrófono con Whisper. Corta el audio por silencios y corrige las repeticiones en bucle.
- **Texto → Voz**: voces naturales en español sin internet (Piper: España, México y Argentina; Kokoro, en prueba), voces de Microsoft Azure con tu propia clave, y voces básicas para inglés, portugués, francés y alemán. Descarga en .wav. Pantalla **Comparar voces** para escuchar el mismo texto con varias voces y elegir. Lee bien números, fechas, horas, monedas, abreviaturas y siglas, con pausas naturales entre frases y párrafos.
- **Modo Poema**: pausa en cada verso y entre estrofas, con un ritmo más pausado.
- **Audiolibros**: abre un PDF, EPUB, Word o TXT, detecta los capítulos y genera un MP3 por capítulo. Puedes pausar y continuar después, y descargarlo todo en .zip.
- Los modelos de IA se descargan la primera vez y quedan guardados; después funciona sin internet.
- La IA trabaja en un proceso aparte (Web Worker), así la pantalla nunca se congela, y usa varios núcleos del procesador gracias a las cabeceras de aislamiento que añade el service worker.

## Cómo probarla
Abre `index.html` desde un servidor web (por ejemplo GitHub Pages) y, en Chrome para Android, toca **Instalar**. Funciona mejor en Chrome o Edge.

Hecha con HTML, CSS y JavaScript, usando transformers.js (Whisper, MMS y Kokoro), Piper, ONNX Runtime, pdf.js, mammoth, JSZip y lamejs.

## Compartir

- Comparte el audio generado (MP3) o el texto transcrito a WhatsApp, Telegram o correo con el botón **📤 Compartir**.
- Con la app instalada en Android, comparte un audio de WhatsApp **hacia VozFlow** y se transcribe solo.

## Leer y revisar

- **Lectura resaltada**: al escuchar un texto generado o un audiolibro, la frase que suena se ilumina. Toca cualquier frase para saltar a ese momento.
- **Transcripción en párrafos**, separados según los silencios del audio, y vista **Seguir con el audio** para revisarla.
- **Subtítulos .srt** de cualquier audio o video transcrito, una frase por subtítulo y en 2 líneas como máximo.
