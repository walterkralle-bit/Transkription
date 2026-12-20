# Transkriptions-App

[App öffnen](https://walterkralle-bit.github.io/Transkription/) · Browser-App ohne eigenes Backend.

## Einstieg

1. **API-Schlüssel** öffnen. Für die Textauswertung wahlweise einen OpenAI- oder einen Anthropic-Key (Claude) hinterlegen. Für reine Transkription ist kein Schlüssel nötig: **Spracherkennung → Lokal im Browser** läuft auf deinem Gerät. Optional steht mit OpenAI-Key **OpenAI Whisper** zur Wahl. Nach dem Speichern klappt das Schlüsselfeld automatisch zu. Keine Abos oder Passwörter eintragen.
2. **Bereich** wählen: „Nur Transkript“ verzichtet auf die Auswertung, „Allgemein“ fasst fachneutral zusammen, „Wärmepumpenberatung“ nutzt den bisherigen Energieberatungs-Prompt.
3. **Audio** aufnehmen bzw. hochladen oder über **Text einfügen** ein bestehendes Transkript auswerten. Im Textmodus genügt der Schlüssel des gewählten Textmodells.
4. Zum Wechseln von Bereich oder Modell nach der Transkription **Neu auswerten** wählen. Dabei wird nur das vorliegende Transkript gesendet, kein Audio. Rückfragen verwenden den Bereich und das Modell der angezeigten Zusammenfassung, auch nach einer Änderung der Auswahl.

## Eigene Bereiche

Textmodell auswählen → **+ Neuer Bereich** → Name und kurze Beschreibung eingeben → **Systemprompt generieren**. Nur Name und Beschreibung gehen an das gewählte Textmodell. Den Vorschlag prüfen und bei Bedarf anpassen oder selbst einen Prompt schreiben. Erst **Bereich speichern** übernimmt ihn lokal und wählt ihn aus. Eigene Bereiche lassen sich bearbeiten oder löschen; Vorlagen bleiben unverändert.

## Datenschutz und Kosten

- Schlüssel gelten standardmäßig für den Tab (sessionStorage), optional dauerhaft (localStorage). Bisher gespeicherte OpenAI-Keys bleiben nutzbar. Über **Entfernen** lässt sich der Schlüssel aus diesem Tab und dem dauerhaften Speicher entfernen.
- Browserspeicher ist kein sicherer Tresor: Skripte derselben Origin können die Schlüssel lesen. Nur auf vertrauenswürdigen Geräten und mit begrenzten API-Budgets nutzen. Für gemeinsam genutzte Umgebungen einen abgesicherten Backend-Proxy einsetzen.
- Bei lokaler Spracherkennung verlässt Audio das Gerät nicht. Beim ersten Mal lädt der Browser rund 100 MB Modelldaten (Whisper base, quantisiert, von Hugging Face und jsDelivr) und legt sie im Browser-Cache ab; lokal ist weniger genau und auf Mobilgeräten langsamer als OpenAI Whisper. Nur bei **OpenAI Whisper** geht Audio an OpenAI. Die Textauswertung sendet das Transkript und den Systemprompt direkt an OpenAI oder Anthropic. Bei Rückfragen werden zusätzlich die bisherige Auswertung und die Ergänzung übermittelt. Kein automatischer Anbieterwechsel. API-Aufrufe können Kosten verursachen.
- Bereiche, Modellwahl und Bereichsauswahl bleiben lokal im Browser. Transkripte und Antworten speichert die App nicht dauerhaft. Ergebnisse vor dem Schließen kopieren. Nur mit Einwilligung aufnehmen und übermitteln.

## Lange Aufnahmen und große Uploads

OpenAIs Transkriptions-Endpunkt akzeptiert höchstens 25 MB pro Datei. Die App
verwendet deshalb ein konservatives Limit von 24 MB je Request.

- Direkt in der App erstellte Aufnahmen werden alle 10 Minuten als eigenständige
  Audiodatei abgeschlossen.
- Importierte Audiodateien werden bis einschließlich **5 Stunden** unterstützt.
  Die frühere Begrenzung auf 250 MB entfällt, auch mehrgigabytegroße WAV-Dateien
  können ausgewählt werden. Die Laufzeit wird vor der Transkription geprüft.
- Die Originaldatei wird über FFmpegs WORKERFS direkt dateibasiert gelesen und
  nicht vollständig in den WebAssembly-Arbeitsspeicher kopiert. Es wird jeweils
  nur ein eigenständiger Zehn-Minuten-Abschnitt als Mono-PCM-WAV (16 kHz, 16 Bit)
  erzeugt. Ein voller Abschnitt ist ca. 19,2 MB groß, unter dem API-Limit.
- Nach jedem Abschnitt wird die temporäre WAV-Datei freigegeben. Die Transkripte
  werden in zeitlicher Reihenfolge zusammengefügt; fünf Stunden ergeben 30
  Requests. Es findet kein Byte-Slicing komprimierter Container statt.
- Bereits fertig transkribierte Abschnitte bleiben bei einem späteren Fehler in
  der Oberfläche sichtbar und kopierbar.
- Dateien ohne Laufzeitmetadaten, beispielsweise manche WebM-Aufnahmen, werden
  zunächst ohne Ausgabe einer kompletten WAV-Datei geprüft. Sehr lange Importe
  können entsprechend Zeit benötigen; die Seite muss geöffnet bleiben.
- Temporäre API-Netzwerkfehler, Rate Limits und 5xx-Antworten werden bis zu
  zweimal wiederholt. Pro API-Abschnitt gilt ein Timeout von fünf Minuten;
  lokale Dauerprüfung bzw. einzelne Konvertierung haben maximal 30 Minuten.

### Formate und Browser-Verarbeitung

Unterstützte Importformate: MP3, M4A/MP4 (AAC), WAV, WebM/Opus, Ogg/Opus und
FLAC, abhängig von den im FFmpeg-Core verfügbaren Codecs. Nicht dekodierbare
Dateien erhalten eine Fehlermeldung mit Format-Hinweis. Dateien über fünf Stunden
werden mit einem konkreten Hinweis zur Laufzeit abgelehnt.

Der Single-Thread-FFmpeg-Core (Version 0.12.10, ca. 32 MB) wird bei Dateiimporten
von jsDelivr geladen und per SHA-256 geprüft. Der JS-Wrapper `@ffmpeg/ffmpeg`
0.12.15 liegt unter `vendor/ffmpeg/`. Die Konvertierung läuft in einem Web Worker.
Der Spitzenbedarf für Audiodaten hängt von einem Abschnitt und dem Decoder ab,
nicht von allen erzeugten WAV-Dateien oder einer vollständigen PCM-Aufnahme.
Die In-App-Aufnahme verwendet weiterhin ihr bisheriges Aufnahmeverfahren.

**Datenschutz:** Die Originaldatei bleibt im Browser. Sie wird weder an jsDelivr
noch an einen eigenen Server übertragen. Erst die erzeugten Audioabschnitte gehen
sequenziell direkt vom Browser an `api.openai.com`. Der OpenAI-Key wird im Authorization-Header an OpenAI gesendet.

## Stack

- Vanilla HTML/CSS/JS (kein Build-Step)
- Whisper-1 für Transkription
- OpenAI Chat Completions oder Anthropic Messages für Textaufgaben
- Hosted via GitHub Pages

## Lokal entwickeln

```bash
python3 -m http.server 8000
# → http://localhost:8000
```

## Validierung langer Importe

`npm test` prüft unter anderem die Fünf-Stunden-Grenze, 30 sequenzielle Abschnitte,
Dateien über 3 GB, die Freigabe temporärer Daten und fehlende Laufzeitmetadaten.
Wenn native `ffmpeg` und `ffprobe` verfügbar sind, prüft ein Integrationstest den
Anfang und das Ende einer echten fünfstündigen 48-kHz-Stereo-WAV-Datei. Sie wird
als temporäre Sparse-Datei erzeugt und anschließend gelöscht. `npm run check`
prüft zusätzlich die JavaScript-Syntax.
