export function speechMode(hasOpenAI, preference) {
  return hasOpenAI && preference !== "local" ? "openai" : "local";
}

let worker;
function recognize(samples, language, report) {
  return new Promise((resolve, reject) => {
    worker ??= new Worker(new URL("./speech-worker.mjs", import.meta.url), { type: "module" });
    let timer;
    function fail(message) {
      clearTimeout(timer);
      worker.terminate();
      worker = null;
      reject(new Error(message));
    }
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => fail("Zeitüberschreitung bei der lokalen Erkennung. Bitte kürzere Abschnitte versuchen."), 30 * 60 * 1000);
    }
    resetTimer();
    worker.onerror = () => fail("Spracherkennung nicht verfügbar. Bitte Internetverbindung und Browser prüfen.");
    worker.onmessage = ({ data }) => {
      if (data.progress) {
        resetTimer();
        report(data.progress);
      } else if (data.error) {
        fail(data.error);
      } else {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = null;
        resolve(data.text);
      }
    };
    worker.postMessage({ samples, language }, [samples.buffer]);
  });
}

// Uploads already arrive as 16 kHz WAV. For microphone segments, decode
// the browser's own recording format and resample before passing only PCM.
export async function localTranscript(blob, language, report) {
  report("Bereite lokale Spracherkennung vor …");
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const buffer = await decoder.decodeAudioData(await blob.arrayBuffer());
  const samples = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] += data[i] / buffer.numberOfChannels;
  }
  report("Lade lokales Sprachmodell …");
  return recognize(samples, language, report);
}
