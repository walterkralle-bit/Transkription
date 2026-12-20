import { speechMode } from "./speech.mjs";
import { ask, generator, makeContext, models, presets } from "./analysis.mjs";

const $ = id => document.getElementById(id);
const providers = { openai: "OpenAI", anthropic: "Anthropic (Claude)" };
const editor = $("editor");
const contextSelect = $("context");
const modelSelect = $("model");
const storage = "transcription.contexts.v1";
let custom = [];
let editing;
let generation = 0;

export function readKey(provider) {
  const name = provider + "_api_key";
  return sessionStorage.getItem(name) || localStorage.getItem(name) || "";
}

function showSpeechMode() {
  const local = $("speech").value === "local";
  $("language-field").hidden = !local;
  $("speech-info").textContent = local
    ? "Audio bleibt auf diesem Gerät. Beim ersten Mal werden rund 100 MB für die Spracherkennung geladen. Lange Aufnahmen können auf Mobilgeräten länger dauern."
    : "Audio wird zur Transkription an OpenAI gesendet. Es fallen API-Kosten an.";
  $("followup-speech").textContent = local ? "Spracherkennung lokal im Browser" : "Spracherkennung über OpenAI";
}

function updateKeys() {
  const saved = [];
  for (const [provider, label] of Object.entries(providers)) {
    const present = Boolean(readKey(provider));
    if (present) saved.push(label);
    $(provider).placeholder = present ? "Gespeichert · zum Ersetzen neu eingeben" : provider === "openai" ? "sk-…" : "sk-ant-…";
    $("remove-" + provider).hidden = !present;
  }
  $("key-state").textContent = saved.length ? "✓ " + saved.join(" · ") : "Einrichten";
  const hasOpenAI = Boolean(readKey("openai"));
  $("cloud-option").disabled = !hasOpenAI;
  $("speech").value = speechMode(hasOpenAI, localStorage.getItem("transcription.speech"));
  showSpeechMode();
}

function setupKey(provider, label) {
  const section = document.createElement("section");
  // Only static provider labels and IDs are interpolated, never key values.
  section.innerHTML = `
    <label for="${provider}">${label} API-Key</label>
    <input type="password" id="${provider}" autocomplete="off" spellcheck="false">
    <label><input type="checkbox" id="persist-${provider}"> Auf diesem Gerät merken</label>
    <div class="row">
      <button type="button" id="save-${provider}">Speichern</button>
      <button type="button" class="ghost" id="remove-${provider}">Entfernen</button>
    </div>`;
  $("providers").append(section);
  const name = provider + "_api_key";
  const input = $(provider);
  const persist = $("persist-" + provider);
  persist.checked = !!localStorage.getItem(name);
  function store(remove) {
    const value = input.value.trim();
    const feedback = $("key-feedback");
    if (!remove && (!value.startsWith("sk-") || /\s/.test(value) ||
        value.startsWith("sk-ant-") !== (provider === "anthropic"))) {
      feedback.textContent = `Bitte einen passenden API-Key für ${label} eingeben.`;
      input.focus();
      return;
    }
    try {
      if (remove) {
        localStorage.removeItem(name);
        sessionStorage.removeItem(name);
        persist.checked = false;
      } else {
        const [target, other] = persist.checked ? [localStorage, sessionStorage] : [sessionStorage, localStorage];
        target.setItem(name, value);
        other.removeItem(name);
      }
      input.value = "";
      updateKeys();
      if (!remove && !readKey(selectedModel().provider)) {
        modelSelect.value = models.find(m => m.provider === provider).id;
        modelSelect.dispatchEvent(new Event("change"));
      }
      const scope = persist.checked ? "auf diesem Gerät" : "für diesen Tab";
      feedback.textContent = remove ? `${label} entfernt.` : `${label} ${scope} gespeichert.`;
      if (!remove) {
        $("keys").open = false;
        $("keys").querySelector("summary").focus();
      }
    } catch {
      feedback.textContent = "Speicherung fehlgeschlagen. Bitte Browsereinstellungen prüfen.";
    }
  }
  $("save-" + provider).onclick = () => store(false);
  $("remove-" + provider).onclick = () => store(true);
}

export function requireKey(provider) {
  const key = readKey(provider);
  if (!key || key.startsWith("sk-ant-") !== (provider === "anthropic")) {
    if (!editor.open) {
      $("keys").open = true;
      $(provider).focus();
    }
    throw new Error(`Bitte zuerst unter API-Schlüssel einen Key für ${providers[provider]} speichern.`);
  }
  return key;
}

export function connection(model = selectedModel()) {
  return { model, key: requireKey(model.provider) };
}

export function selectedModel() {
  return models.find(m => m.id === modelSelect.value);
}

export function context() {
  return [...presets, ...custom].find(c => c.id === contextSelect.value);
}

function showContext() {
  const current = context();
  $("context-info").textContent = current.description || "Eigener Systemprompt";
  $("edit-context").hidden = !custom.includes(current);
}

function render(selected) {
  const all = [...presets, ...custom];
  contextSelect.replaceChildren(...all.map(c => new Option(c.name, c.id)));
  contextSelect.value = all.some(c => c.id === selected) ? selected : presets[0].id;
  showContext();
}

function openEditor(item) {
  editing = item;
  $("editor-title").textContent = item ? "Bereich bearbeiten" : "Neuer Bereich";
  $("delete-context").hidden = !item;
  for (const field of ["name", "description", "prompt"]) $(field).value = item?.[field] || "";
  $("generation-info").textContent = `Nur Name und Beschreibung gehen an ${selectedModel().name}.`;
  $("feedback").textContent = "";
  editor.showModal();
}

function setGenerating(active) {
  $("draft").disabled = $("save-context").disabled = $("delete-context").disabled = active;
}

async function generate() {
  const name = $("name").value.trim();
  const description = $("description").value.trim();
  if (!name || !description) {
    $("feedback").textContent = "Bitte Name und Kurzbeschreibung eingeben.";
    return;
  }
  if ($("prompt").value.trim() && !confirm("Den Entwurf durch einen neuen Vorschlag ersetzen?")) return;
  const token = ++generation;
  setGenerating(true);
  $("feedback").textContent = "Entwurf wird erstellt …";
  try {
    const prompt = await ask(connection(), generator, JSON.stringify({ name, description }));
    if (token !== generation) return;
    $("prompt").value = prompt;
    $("feedback").textContent = "Entwurf bereit. Bitte prüfen, bei Bedarf ändern und speichern.";
  } catch (e) {
    if (token === generation) $("feedback").textContent = e.message;
  } finally {
    if (token === generation) {
      setGenerating(false);
      $("prompt").focus();
    }
  }
}

function commit(remove) {
  try {
    const next = custom.filter(c => c !== editing);
    let id = "general";
    if (!remove) {
      const item = makeContext({
        id: editing?.id, name: $("name").value, description: $("description").value, prompt: $("prompt").value,
      }, custom);
      next.push(item);
      id = item.id;
    }
    localStorage.setItem(storage, JSON.stringify(next));
    custom = next;
    render(id);
    contextSelect.dispatchEvent(new Event("change"));
    editor.close();
  } catch (error) {
    $("feedback").textContent = error.message;
  }
}

export function setupSettings(onChange) {
  for (const [id, label] of Object.entries(providers)) setupKey(id, label);
  updateKeys();
  $("speech").onchange = () => {
    showSpeechMode();
    localStorage.setItem("transcription.speech", $("speech").value);
  };
  $("keys").open = !readKey("openai") && !readKey("anthropic");
  modelSelect.replaceChildren(...models.map(m => new Option(m.name, m.id)));
  const last = localStorage.getItem("transcription.model");
  if (models.some(m => m.id === last)) modelSelect.value = last;
  else if (!readKey("openai") && readKey("anthropic")) modelSelect.value = models[1].id;
  modelSelect.onchange = () => localStorage.setItem("transcription.model", modelSelect.value);
  try {
    const items = JSON.parse(localStorage.getItem(storage) || "[]");
    custom = items.filter(c => c && ["id", "name", "description", "prompt"].every(k => typeof c[k] === "string")
      && c.prompt.trim() && !presets.some(p => p.id === c.id));
  } catch {
    $("key-feedback").textContent = "Gespeicherte Bereiche konnten nicht geladen werden.";
    $("keys").open = true;
  }
  render(localStorage.getItem("transcription.context"));
  contextSelect.onchange = () => {
    showContext();
    onChange();
    localStorage.setItem("transcription.context", contextSelect.value);
  };
  $("new-context").onclick = () => openEditor();
  $("edit-context").onclick = () => openEditor(context());
  $("generate").onclick = generate;
  $("save-context").onclick = () => commit(false);
  $("delete-context").onclick = () => {
    if (editing && confirm(`Bereich „${editing.name}“ wirklich löschen?`)) commit(true);
  };
  $("cancel").onclick = () => editor.close();
  editor.onclose = () => {
    generation++;
    setGenerating(false);
  };
}
