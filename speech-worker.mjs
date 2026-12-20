// Deliberately separate worker: no API keys or web storage in this context.
import { env, pipeline } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js";

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
let recognizer;

self.onmessage = async ({ data: { samples, language } }) => {
  try {
    if (!recognizer) {
      recognizer = await pipeline("automatic-speech-recognition", "Xenova/whisper-base", {
        revision: "64da57285918e20ea79ea5c88eed7197933abaa8",
        device: "wasm",
        dtype: "q8",
        progress_callback(event) {
          if (event.status === "progress" && event.file.endsWith(".onnx") && Number.isFinite(event.progress)) {
            const component = event.file.includes("encoder") ? "Spracherkennung" : "Textdecoder";
            self.postMessage({ progress: `Lade ${component} · ${Math.floor(event.progress)} %` });
          }
        },
      });
    }
    self.postMessage({ progress: "Transkribiere auf diesem Gerät …" });
    const output = await recognizer(samples, {
      task: "transcribe", ...(language === "auto" ? {} : { language }),
      chunk_length_s: 30, stride_length_s: 5,
    });
    self.postMessage({ text: output.text.trim() });
  } catch {
    self.postMessage({ error: recognizer
      ? "Lokale Erkennung fehlgeschlagen. Bitte kürzere Aufnahme oder anderes Gerät versuchen."
      : "Sprachmodell konnte nicht geladen werden. Bitte Netzwerk, Browser und freien Speicher prüfen." });
  }
};
