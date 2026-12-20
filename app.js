import {
  MAX_API_ATTEMPTS,
  RECORDING_SEGMENT_MS,
  TARGET_AUDIO_BITS_PER_SECOND,
  TRANSCRIPTION_TIMEOUT_MS,
  assertTranscriptionPart,
  extensionForMime,
  formatBytes,
  isPreparedUploadRequired,
  isRetryableStatus,
  preparationStatus,
  retryDelayMs,
} from "./audio-utils.mjs";
import { prepareAudioUpload } from "./audio-transcoder.mjs";

import { localTranscript } from "./speech.mjs";
import { ask } from "./analysis.mjs";
import { setupSettings, context, requireKey, connection } from "./settings.mjs";

const TRANSCRIBE_MODEL = "whisper-1";
const $ = (id) => document.getElementById(id);

const fileInput = $("audio-file");
const runBtn = $("run");
const recordBtn = $("record-btn");
const recordStatus = $("record-status");
const sourceHint = $("source-hint");
const statusCard = $("status-card");
const statusText = $("status-text");
const progress = $("progress");
const transcriptCard = $("transcript-card");
const transcriptArea = $("transcript");
const copyTranscriptBtn = $("copy-transcript");
const summaryCard = $("summary-card");
const summaryDiv = $("summary");
const copySummaryBtn = $("copy-summary");
const followupCard = $("followup-card");
const followupText = $("followup-text");
const followupRunBtn = $("followup-run");
const followupRecordBtn = $("followup-record-btn");
const followupRecordStatus = $("followup-record-status");
const followupSourceHint = $("followup-source-hint");

let mediaRecorder = null;
let recordedChunks = [];
let recordedBlobs = [];
let recordingStream = null;
let recordingMime = "";
let recordingSegmentTimer = null;
let recordingStopRequested = false;
let recordTimer = null;
let recordStartedAt = 0;
let followupMediaRecorder = null;
let followupRecordedChunks = [];
let followupRecordedBlob = null;
let followupRecordTimer = null;
let followupRecordStartedAt = 0;

let textMode = false;
let result = null;
let busy = false;

function setBusy(value) {
  busy = value;
  $("controls").disabled = value;
  followupRecordBtn.disabled = followupText.disabled = value;
  updateRunState();
}

function updateRunState() {
  const hasAudio = fileInput.files.length > 0 || recordedBlobs.length > 0;
  const raw = !context().prompt;
  const recording = recordingStream || followupMediaRecorder?.state === "recording";
  runBtn.disabled = busy || !!recording || (textMode ? !$("source-text").value.trim() : !hasAudio);
  runBtn.textContent = textMode ? (raw ? "Text übernehmen" : "Text auswerten")
    : (raw ? "Nur transkribieren" : "Transkribieren & auswerten");
  $("reanalyze").hidden = raw;
  $("reanalyze").textContent = "Neu auswerten · " + context().name;
  $("reanalyze").disabled = busy || !!recording;
  $("text-tab").disabled = !!recordingStream;
  fileInput.disabled = !!recordingStream;
  if (recordedBlobs.length) {
    const totalBytes = recordedBlobs.reduce((sum, part) => sum + part.size, 0);
    sourceHint.hidden = false;
    sourceHint.textContent = `Aufnahme bereit (${fmtDuration(Date.now() - recordStartedAt)}, ${formatBytes(totalBytes)}, ${recordedBlobs.length} Abschnitt(e))`;
  } else if (fileInput.files.length) {
    const file = fileInput.files[0];
    sourceHint.hidden = false;
    sourceHint.textContent = `Datei: ${file.name} (${formatBytes(file.size)})${
      isPreparedUploadRequired(file) ? " – wird im Browser geteilt" : ""
    }`;
  } else {
    sourceHint.hidden = true;
  }

  const hasFollowupAudio = followupRecordedBlob !== null;
  followupRunBtn.disabled = busy || !!recording || (!followupText.value.trim() && !hasFollowupAudio);
  if (followupRecordedBlob) {
    followupSourceHint.hidden = false;
    followupSourceHint.textContent = `Rückfrage-Aufnahme bereit (${(followupRecordedBlob.size / 1024).toFixed(0)} KB)`;
  } else {
    followupSourceHint.hidden = true;
  }
}

function pickAudioMime() {
  // iOS Safari supports only audio/mp4; put it first so we don't pick an unsupported one
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const candidates = isIOS
    ? ["audio/mp4", "audio/aac", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const m of candidates) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

async function toggleRecording() {
  if (recordingStream && !recordingStopRequested) {
    recordingStopRequested = true;
    clearTimeout(recordingSegmentTimer);
    if (mediaRecorder && mediaRecorder.state === "recording") mediaRecorder.stop();
    return;
  }

  if (typeof MediaRecorder === "undefined") {
    showStatus("Browser unterstützt MediaRecorder nicht. Bitte Datei hochladen.");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showStatus("Browser unterstützt keinen Mikrofonzugriff. (HTTPS aktiv? iOS: Safari verwenden, nicht in-App-Browser)");
    return;
  }

  recordStatus.textContent = "Mikrofon wird angefragt...";

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    showStatus(`Mikrofon-Zugriff verweigert: ${e.name || ""} ${e.message || e}`);
    recordStatus.textContent = "";
    return;
  }

  try {
    recordingStream = stream;
    recordingMime = pickAudioMime();
    recordingStopRequested = false;
    recordedBlobs = [];
    fileInput.value = "";
    recordStartedAt = Date.now();
    recordBtn.classList.add("recording");
    recordBtn.textContent = "⏹ Stoppen";
    recordStatus.textContent = "00:00";
    recordTimer = setInterval(() => {
      recordStatus.textContent = fmtDuration(Date.now() - recordStartedAt);
    }, 250);
    startRecordingSegment();
    updateRunState();
  } catch (e) {
    stream.getTracks().forEach((track) => track.stop());
    recordingStream = null;
    showStatus(`Aufnahme konnte nicht starten: ${e.name || ""} ${e.message || e}`);
    recordStatus.textContent = "";
  }
}

function createMainMediaRecorder() {
  const candidates = [
    { ...(recordingMime ? { mimeType: recordingMime } : {}), audioBitsPerSecond: TARGET_AUDIO_BITS_PER_SECOND },
    recordingMime ? { mimeType: recordingMime } : {},
    { audioBitsPerSecond: TARGET_AUDIO_BITS_PER_SECOND },
    {},
  ];
  for (const options of candidates) {
    try {
      return new MediaRecorder(recordingStream, options);
    } catch (e) {
      // Safari differs by release in which MIME/bitrate combinations it accepts.
    }
  }
  throw new Error("Kein unterstütztes Aufnahmeformat gefunden.");
}

function startRecordingSegment() {
  mediaRecorder = createMainMediaRecorder();
  recordedChunks = [];

  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  };
  mediaRecorder.onerror = (e) => {
    recordingStopRequested = true;
    showStatus(`Aufnahme-Fehler: ${e.error?.name || ""} ${e.error?.message || e}`);
  };
  mediaRecorder.onstop = () => {
    clearTimeout(recordingSegmentTimer);
    const type = mediaRecorder.mimeType || recordingMime || "audio/mp4";
    const blob = new Blob(recordedChunks, { type });
    if (blob.size > 0) recordedBlobs.push(blob);

    if (!recordingStopRequested) {
      startRecordingSegment();
      return;
    }

    recordingStream.getTracks().forEach((track) => track.stop());
    recordingStream = null;
    recordBtn.classList.remove("recording");
    recordBtn.textContent = "🎤 Neu aufnehmen";
    clearInterval(recordTimer);
    recordStatus.textContent = `Aufnahme: ${fmtDuration(Date.now() - recordStartedAt)}`;
    updateRunState();
  };

  // Each stop creates a self-contained media file. Byte-slicing WebM/MP4 would
  // create invalid fragments, so long recordings are split at recording time.
  mediaRecorder.start(1000);
  recordingSegmentTimer = setTimeout(() => {
    if (mediaRecorder.state === "recording") mediaRecorder.stop();
  }, RECORDING_SEGMENT_MS);
}

async function toggleFollowupRecording() {
  if (followupMediaRecorder && followupMediaRecorder.state === "recording") {
    followupMediaRecorder.stop();
    return;
  }

  if (typeof MediaRecorder === "undefined") {
    showStatus("Browser unterstützt MediaRecorder nicht. Bitte Rückfrage als Text schreiben.");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showStatus("Browser unterstützt keinen Mikrofonzugriff für Rückfragen.");
    return;
  }

  followupRecordStatus.textContent = "Mikrofon wird angefragt...";

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    showStatus(`Mikrofon-Zugriff verweigert: ${e.name || ""} ${e.message || e}`);
    followupRecordStatus.textContent = "";
    return;
  }

  try {
    const mime = pickAudioMime();
    try {
      followupMediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (ctorErr) {
      followupMediaRecorder = new MediaRecorder(stream);
    }
    followupRecordedChunks = [];
    followupRecordedBlob = null;

    followupMediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) followupRecordedChunks.push(e.data);
    };
    followupMediaRecorder.onerror = (e) => {
      showStatus(`Rückfrage-Aufnahme-Fehler: ${e.error?.name || ""} ${e.error?.message || e}`);
    };
    followupMediaRecorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const type = followupMediaRecorder.mimeType || "audio/mp4";
      followupRecordedBlob = new Blob(followupRecordedChunks, { type });
      followupRecordBtn.classList.remove("recording");
      followupRecordBtn.textContent = "🎤 Rückfrage neu aufnehmen";
      clearInterval(followupRecordTimer);
      followupRecordStatus.textContent = `Aufnahme: ${fmtDuration(Date.now() - followupRecordStartedAt)}`;
      updateRunState();
    };

    followupMediaRecorder.start(1000);
    updateRunState();
    followupRecordStartedAt = Date.now();
    followupRecordBtn.classList.add("recording");
    followupRecordBtn.textContent = "⏹ Stoppen";
    followupRecordStatus.textContent = "00:00";
    followupRecordTimer = setInterval(() => {
      followupRecordStatus.textContent = fmtDuration(Date.now() - followupRecordStartedAt);
    }, 250);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    showStatus(`Rückfrage-Aufnahme konnte nicht starten: ${e.name || ""} ${e.message || e}`);
    followupRecordStatus.textContent = "";
  }
}

function showStatus(msg, busy = false, value = null) {
  statusCard.hidden = false;
  statusText.textContent = msg;
  progress.hidden = !busy;
  if (!busy || value === null) {
    progress.removeAttribute("value");
  } else {
    progress.max = 1;
    progress.value = Math.max(0, Math.min(1, value));
  }
}

function showPreparationProgress(phase, value) {
  const status = preparationStatus(phase, value);
  showStatus(status.label, true, status.progress);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function speechClient() {
  if ($("speech").value === "local") {
    const language = $("language").value;
    return (file, _name, label = "Rückfrage") =>
      localTranscript(file, language, message => showStatus(label + " · " + message, true));
  }
  const key = requireKey("openai");
  return (file, name) => transcribeCloud(file, key, name);
}

async function transcribeCloud(file, key, fallbackName) {
  assertTranscriptionPart(file);
  const name = file.name || fallbackName || `recording.${extensionForMime(file.type)}`;

  for (let attempt = 1; attempt <= MAX_API_ATTEMPTS; attempt += 1) {
    const fd = new FormData();
    fd.append("file", file, name);
    fd.append("model", TRANSCRIBE_MODEL);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TRANSCRIPTION_TIMEOUT_MS);
    try {
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST", redirect: "error",
        headers: { Authorization: `Bearer ${key}` },
        body: fd,
        signal: controller.signal,
      });
      if (res.ok) return (await res.json()).text;

      if (!isRetryableStatus(res.status) || attempt === MAX_API_ATTEMPTS) {
        throw new Error(`Whisper-Fehler ${res.status}: Bitte OpenAI-Key, Guthaben und Audio prüfen.`);
      }
      await sleep(retryDelayMs(attempt, res.headers.get("Retry-After")));
    } catch (e) {
      if (e.message?.startsWith("Whisper-Fehler")) throw e;
      if (attempt === MAX_API_ATTEMPTS) {
        if (e.name === "AbortError") throw new Error("Zeitüberschreitung bei der Transkription.");
        throw e;
      }
      await sleep(retryDelayMs(attempt));
    } finally {
      clearTimeout(timer);
    }
  }
}

async function analyze(transcript, area, client) {
  showStatus("Werte Transkript aus …", true);
  const summary = await ask(client, area.prompt, transcript);
  result = { area, model: client.model, transcript };
  $("result-info").textContent = `${area.name} · ${client.model.name}`;
  $("followup-info").textContent = `Mit Transkript und Zusammenfassung an ${client.model.name} · ${area.name}`;
  summaryDiv.textContent = summary;
  summaryCard.hidden = followupCard.hidden = false;
  followupText.value = "";
  followupRecordedBlob = null;
  followupRecordStatus.textContent = "";
  statusCard.hidden = true;
}

async function run(reuse = false) {
  if (busy) return;
  const upload = fileInput.files[0];
  const area = context();
  let preparedUpload = null;
  try {
    const transcribe = !reuse && !textMode ? speechClient() : null;
    const client = area.prompt ? connection() : null;
    setBusy(true);
    if (reuse) {
      await analyze(transcriptArea.value, area, client);
      return;
    }
    result = null;
    transcriptCard.hidden = summaryCard.hidden = followupCard.hidden = true;
    transcriptArea.value = "";
    statusCard.hidden = true;
    const transcripts = [];
    if (textMode) {
      transcripts.push($("source-text").value.trim());
    } else if (recordedBlobs.length) {
      for (let index = 0; index < recordedBlobs.length; index += 1) {
        showStatus(
          `Transkribiere Abschnitt ${index + 1} von ${recordedBlobs.length}...`,
          true,
          index / recordedBlobs.length,
        );
        const extension = extensionForMime(recordedBlobs[index].type);
        transcripts.push(await transcribe(
          recordedBlobs[index],
          `recording-${index + 1}.${extension}`,
          `Abschnitt ${index + 1} von ${recordedBlobs.length}`,
        ));
        transcriptArea.value = transcripts.join("\n\n");
        transcriptCard.hidden = false;
      }
    } else {
      preparedUpload = await prepareAudioUpload(upload, showPreparationProgress);
      for (let index = 0; index < preparedUpload.count; index += 1) {
        showStatus(
          `Transkribiere erzeugten Abschnitt ${index + 1} von ${preparedUpload.count}...`,
          true,
          index / preparedUpload.count,
        );
        const part = await preparedUpload.takePart(index);
        showStatus(`Transkribiere Abschnitt ${index + 1} von ${preparedUpload.count}...`, true, index / preparedUpload.count);
        transcripts.push(await transcribe(part, `upload-${index + 1}.wav`, `Abschnitt ${index + 1} von ${preparedUpload.count}`));
        transcriptArea.value = transcripts.join("\n\n");
        transcriptCard.hidden = false;
      }
    }
    const transcript = transcripts.join("\n\n");
    transcriptArea.value = transcript;
    transcriptCard.hidden = false;

    if (!transcript.trim()) throw new Error("Kein Text erkannt.");
    if (client) await analyze(transcript, area, client);
    else statusCard.hidden = true;
  } catch (e) {
    showStatus(e.message || String(e));
  } finally {
    try {
      if (preparedUpload) await preparedUpload.cleanup();
    } finally {
      setBusy(false);
    }
  }
}

async function runFollowup() {
  if (!result || busy) return;
  const file = followupRecordedBlob;
  try {
    const client = connection(result.model);
    const transcribe = file ? speechClient() : null;
    setBusy(true);
    if (file) {
      showStatus("Transkribiere Rückfrage …", true);
      const speech = await transcribe(file);
      followupText.value = [followupText.value.trim(), speech].filter(Boolean).join("\n");
      followupRecordedBlob = null;
      followupRecordStatus.textContent = "";
    }
    showStatus("Werte Rückfrage aus …", true);
    const reply = await ask(client,
      result.area.prompt + "\nBeantworte jetzt die Rückfrage bzw. arbeite die Ergänzung ein. Nutze das Transkript und die bisherige Auswertung als Quellen.",
      JSON.stringify({ transkript: result.transcript, auswertung: summaryDiv.textContent, frage: followupText.value.trim() }));
    summaryDiv.textContent += `\n\n${followupText.value.trim()}\n${reply}`;
    followupText.value = "";
    statusCard.hidden = true;
  } catch (e) {
    showStatus(e.message || String(e));
  } finally {
    setBusy(false);
  }
}

function copyToClipboard(text, btn) {
  navigator.clipboard.writeText(text).then(() => {
    const orig = btn.textContent;
    btn.textContent = "Kopiert ✓";
    setTimeout(() => { btn.textContent = orig; }, 1500);
  });
}

setupSettings(updateRunState);
for (const tab of ["audio", "text"]) {
  $(tab + "-tab").onclick = () => {
    textMode = tab === "text";
    $("audio-tab").setAttribute("aria-pressed", String(!textMode));
    $("text-tab").setAttribute("aria-pressed", String(textMode));
    $("audio-panel").hidden = textMode;
    $("text-panel").hidden = !textMode;
    updateRunState();
  };
}
$("source-text").addEventListener("input", updateRunState);
$("reanalyze").onclick = () => run(true);
fileInput.addEventListener("change", () => { recordedBlobs = []; updateRunState(); });
recordBtn.addEventListener("click", toggleRecording);
runBtn.addEventListener("click", () => run());
followupText.addEventListener("input", updateRunState);
followupRecordBtn.addEventListener("click", toggleFollowupRecording);
followupRunBtn.addEventListener("click", runFollowup);
copyTranscriptBtn.addEventListener("click", () => copyToClipboard(transcriptArea.value, copyTranscriptBtn));
copySummaryBtn.addEventListener("click", () => copyToClipboard(summaryDiv.textContent, copySummaryBtn));

updateRunState();
