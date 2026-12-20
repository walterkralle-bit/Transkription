import test from "node:test";
import assert from "node:assert/strict";
import { ask, makeContext, models, presets } from "./analysis.mjs";

const openai = { model: models[0], key: "sk-example" };
const claude = { model: models[1], key: "sk-ant-example" };
const draft = { name: " Team ", description: " Termine ", prompt: " Geprüft " };

test("neutral, raw and specialist contexts are independent", () => {
  const [general, raw, heat] = presets;
  assert.equal(raw.prompt, "");
  assert.match(heat.prompt, /Wärmepumpen/);
  assert.doesNotMatch(general.prompt, /Wärmepumpen/);
});

test("new context stores the reviewed prompt and keeps its ID on edits", () => {
  const first = makeContext(draft, []);
  assert.equal(first.prompt, "Geprüft");
  assert.equal(first.name, "Team");
  const second = makeContext({ ...first, prompt: "Neu" }, [first]);
  assert.equal(first.id, second.id);
  assert.equal(first.prompt, "Geprüft");
  assert.throws(() => makeContext({ ...draft, name: "team" }, [first]), /bereits/);
  assert.throws(() => makeContext({ ...draft, name: "Allgemein" }, []), /bereits/);
  assert.throws(() => makeContext({ ...draft, prompt: "  " }, []), /Systemprompt/);
  assert.throws(() => makeContext({ ...draft, name: "  " }, []), /Namen/);
});

test("Anthropic uses separate system and user fields and joins text blocks only", async () => {
  let call;
  const response = await ask(claude, "Anweisung", "Daten", async (url, opts) => {
    call = { url, ...opts };
    return Response.json({ stop_reason: "end_turn", content: [
      { type: "thinking", thinking: "ignored" }, { type: "text", text: "A" }, { type: "text", text: "B" },
    ] });
  });
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.headers["x-api-key"], claude.key);
  assert.equal(call.headers.Authorization, undefined);
  assert.equal(call.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(call.redirect, "error");
  assert.equal(JSON.parse(call.body).system, "Anweisung");
  assert.deepEqual(JSON.parse(call.body).messages, [{ role: "user", content: "Daten" }]);
  assert.equal(response, "A\nB");
});

test("OpenAI chat uses bearer authentication and the selected system prompt", async () => {
  let call;
  const response = await ask(openai, "Geprüft", "Daten", async (url, opts) => {
    call = { url, ...opts };
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] });
  });
  assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(call.headers.Authorization, "Bearer " + openai.key);
  assert.equal(call.headers["x-api-key"], undefined);
  assert.deepEqual(JSON.parse(call.body).messages, [
    { role: "system", content: "Geprüft" }, { role: "user", content: "Daten" },
  ]);
  assert.equal(response, "OK");
});

test("wrong provider keys never initiate a request", async () => {
  let sent = false;
  for (const client of [{ ...claude, key: openai.key }, { ...openai, key: claude.key }]) {
    await assert.rejects(ask(client, "", "", () => { sent = true; }), /API-Key/);
  }
  assert.equal(sent, false);
});

test("errors neither repeat auth failures nor echo provider secrets", async () => {
  let count = 0;
  await assert.rejects(ask(claude, "", "", async () => {
    count++;
    return new Response("sensitive", { status: 401 });
  }), e => e.message.includes("401") && !e.message.includes("sensitive"));
  assert.equal(count, 1);
});

test("never offer an empty or truncated answer as a complete prompt", async () => {
  await assert.rejects(ask(claude, "", "", async () => Response.json({
    stop_reason: "max_tokens", content: [{ type: "text", text: "partial" }],
  })), /Unvollständige/);
  await assert.rejects(ask(openai, "", "", async () => Response.json({
    choices: [{ finish_reason: "stop", message: { content: " " } }],
  })), /keinen Text/);
});
