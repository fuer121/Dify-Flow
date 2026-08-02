import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "novel-service-"));
process.env.NODE_ENV = "test";
process.env.DATA_DIR = tempDir;
process.env.NOVEL_SERVICE_TEST_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.DIFY_API_BASE = "http://127.0.0.1:9999/v1";
process.env.DIFY_CHAPTER_WORKFLOW_API_KEY = "app-test";
process.env.DIFY_L1_WORKFLOW_API_KEY = "app-l1-test";
process.env.DIFY_L2_WORKFLOW_API_KEY = "app-l2-test";
process.env.DIFY_ANALYSIS_CHAPTER_WORKFLOW_API_KEY = "app-analysis-chapter-test";
process.env.DIFY_ANALYSIS_SUMMARY_WORKFLOW_API_KEY = "app-analysis-summary-test";
process.env.DIFY_L1_WORKFLOW_VERSION = "v1";
process.env.DIFY_L2_WORKFLOW_VERSION = "v1";
process.env.DIFY_ANALYSIS_CHAPTER_WORKFLOW_VERSION = "v1";
process.env.DIFY_ANALYSIS_SUMMARY_WORKFLOW_VERSION = "v1";
process.env.L1_INDEX_PROVIDER = "openai";
process.env.L2_INDEX_PROVIDER = "openai";
process.env.ANALYSIS_PROVIDER = "openai";
process.env.OPENAI_API_KEY = "sk-test";
process.env.OPENAI_RETENTION_MODE = "zdr";
process.env.OPENAI_MODEL = "gpt-5.5";
process.env.OPENAI_API_BASE = "";
process.env.OPENAI_PROXY_URL = "";
process.env.OPENAI_REQUEST_TIMEOUT_MS = "30000";
process.env.OPENAI_MAX_RETRIES = "0";

const db = await import("../server/db.js");
const dify = await import("../server/dify.js");
const appConfig = await import("../server/config.js");
const openai = await import("../server/openai.js");
const promptGuides = await import("../server/promptGuides.js");
const schemaTools = await import("../src/schemaTools.js");
const tasks = await import("../server/tasks.js");
const workflows = await import("../server/workflows.js");
const chapterMapping = await import("../server/chapterMapping.js");

test.after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

test("builds Dify batches and normalizes chapter output", () => {
  assert.deepEqual(dify.buildChapterBatches(1, 25, 10), [
    { startChapter: 1, endChapter: 10 },
    { startChapter: 11, endChapter: 20 },
    { startChapter: 21, endChapter: 25 }
  ]);

  const chapters = dify.normalizeDifyChapterOutput(
    JSON.stringify({
      chapters: [
        { chapter_index: 1, title: "第一章", content: "正文一" },
        { sortid: 2, chapter_title: "第二章", text: "正文二" }
      ]
    }),
    { bookId: "215243", startChapter: 1, endChapter: 2 }
  );

  assert.equal(chapters.length, 2);
  assert.equal(chapters[0].chapter_title, "第一章");
  assert.equal(chapters[1].chapter_index, 2);
  assert.equal(chapters[1].content, "正文二");
});

test("analysis coverage note includes every bound index group", async () => {
  const { analysisIndexCoverageText } = await import("../src/analysisCoverage.js");
  const note = analysisIndexCoverageText({
    promptGroup: { index_group_keys: ["appearance", "items"] },
    indexGroups: [
      { group_key: "appearance", name: "人物形象" },
      { group_key: "items", name: "法宝武器" }
    ],
    coveragesByGroup: {
      appearance: { chapters: { completed: 100, total: 120, facts: 320 } },
      items: { chapters: { completed: 80, total: 120, facts: 210 } }
    }
  });

  assert.equal(note, "事实索引 人物形象 100/120 章，320 条；法宝武器 80/120 章，210 条");
});

test("normalizes Dify L1/L2 workflow outputs from result/text/output/data envelopes", () => {
  const l1 = dify.normalizeDifyL1Output({
    result: JSON.stringify({
      route_schema_version: "l1-route-v1",
      route_entities: [{ name: "陈平安", type: "character", aliases: ["平安"], role: "主角", note: "核心主体" }],
      route_keywords: ["陈平安", "飞剑"],
      signals: [{ category: "item", strength: 0.9, entities: ["飞剑"], keywords: ["飞剑"], reason: "高价值物件" }],
      category_scores: { item: 0.9 }
    })
  });
  assert.equal(l1.route_schema_version, "l1-route-v1");
  assert.equal(l1.route_entities[0].name, "陈平安");
  assert.equal(l1.category_scores.item, 0.9);
  assert.equal(l1.category_scores.character, 0);

  const l2 = dify.normalizeDifyL2Output({
    output: {
      chapter_index: 221,
      chapter_title: "剑仙来此",
      facts: [{
        category: "item",
        entity: "初一",
        aliases: ["本命飞剑"],
        tags: ["飞剑"],
        related_entities: ["陈平安"],
        fact_type: "origin",
        fact: "初一是陈平安本命飞剑之一。",
        evidence: ["本命飞剑"],
        importance: 0.8,
        confidence: 0.9
      }]
    }
  });
  assert.equal(l2.chapter_index, 221);
  assert.equal(l2.chapter_title, "剑仙来此");
  assert.equal(l2.facts.length, 1);
  assert.equal(l2.facts[0].entity, "初一");
  assert.equal(l2.facts[0].category, "item");
  assert.equal(l2.facts[0].scope_fields_complete, false);
});

test("l2 schema accepts optional chapter metadata", () => {
  const schema = openai.l2ChapterFactsSchema();
  assert.equal(schema.properties.chapter_index.type, "integer");
  assert.equal(schema.properties.chapter_title.type, "string");
  assert.equal(schema.required.includes("facts"), true);
});

test("parses Chinese and Arabic chapter headings and classifies notes and splits", () => {
  assert.deepEqual(chapterMapping.parseChapterMapping(JSON.stringify({ content: "第二百三十章 上 降服\n\n正文" })), {
    chapter_number: 230,
    chapter_title: "第二百三十章 上 降服",
    chapter_part: "上",
    chapter_kind: "split"
  });
  assert.equal(chapterMapping.parseChapterMapping(JSON.stringify({ content: "第1章 少年游\n正文" })).chapter_number, 1);
  assert.equal(chapterMapping.parseChapterMapping(JSON.stringify({ content: "上架感言\n谢谢大家" })).chapter_kind, "note");
});

test("audits duplicate chapter numbers and sequence restarts without changing source indexes", () => {
  const mappings = chapterMapping.buildChapterMappings([
    { book_id: "mapping-test", chapter_index: 1, content: JSON.stringify({ content: "第一章 开始" }) },
    { book_id: "mapping-test", chapter_index: 2, content: JSON.stringify({ content: "第二章 继续" }) },
    { book_id: "mapping-test", chapter_index: 3, content: JSON.stringify({ content: "第二章 下 继续" }) },
    { book_id: "mapping-test", chapter_index: 4, content: JSON.stringify({ content: "上架感言" }) },
    { book_id: "mapping-test", chapter_index: 5, content: JSON.stringify({ content: "第一百章 终局" }) },
    { book_id: "mapping-test", chapter_index: 6, content: JSON.stringify({ content: "第1章 后段" }) }
  ]);
  const audit = chapterMapping.buildChapterAudit(mappings);
  assert.deepEqual(mappings.map((entry) => entry.chapter_index), [1, 2, 3, 4, 5, 6]);
  assert.equal(audit.duplicate_groups, 1);
  assert.equal(audit.sequence_restarts, 1);
  assert.equal(mappings.at(-1).chapter_segment, 2);
  assert.equal(chapterMapping.chapterDisplayLabel(mappings.at(-1)), "后段第1章");
  assert.equal(chapterMapping.chapterDisplayLabel(mappings[2]), "第2章·下");
});

test("backfills chapter metadata idempotently and enriches L2 facts with the mapped chapter", async () => {
  const bookId = "chapter-mapping-test";
  await db.ensureBook(bookId, "章节映射测试");
  const content = JSON.stringify({ content: "第二百三十章 上 降服\n\n正文" });
  await db.saveEncryptedChapter({ bookId, chapterIndex: 234, content });
  await db.backfillChapterMappings(bookId);
  const first = db.getChapterMetadata(bookId, 234);
  const beforeHmac = first.content_hmac;
  await db.backfillChapterMappings(bookId);
  const second = db.getChapterMetadata(bookId, 234);
  assert.equal(second.chapter_index, 234);
  assert.equal(second.source_chapter_index, 234);
  assert.equal(second.chapter_number, 230);
  assert.equal(second.chapter_display, "第230章·上");
  assert.equal(second.chapter_kind, "split");
  assert.equal(second.content_hmac, beforeHmac);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "mapping-index",
    chapterIndex: 234,
    status: "completed",
    sourceHmac: beforeHmac,
    model: "test",
    promptHash: "test",
    schemaVersion: "test",
    facts: [{ category: "item", entity: "测试物件", fact: "事实" }]
  });
  const facts = await db.listL2Facts({
    bookId,
    indexGroupKeys: ["mapping-index"],
    startChapter: 234,
    endChapter: 234,
    limit: 10
  });
  assert.equal(facts[0].source_chapter_index, 234);
  assert.equal(facts[0].chapter_number, 230);
  assert.equal(facts[0].chapter_display, "第230章·上");
});

test("encrypts chapter content and stores only metadata in plain SQLite rows", async () => {
  const secretText = "固定测试短句-不应该以明文写入数据库";
  await db.saveEncryptedChapter({
    bookId: "secure-book",
    chapterIndex: 1,
    title: "密文章",
    content: secretText
  });

  const meta = db.getChapterMetadata("secure-book", 1);
  assert.equal(meta.content_length, secretText.length);
  assert.equal(meta.title, "密文章");
  assert.notEqual(meta.content_hmac, secretText);
  assert.equal(await db.decryptChapterContent("secure-book", 1), secretText);

  const dbBytes = await fs.readFile(db.getDbPath());
  assert.equal(dbBytes.includes(Buffer.from(secretText)), false);
});

test("stores summary parts encrypted and exposes resumable metadata", async () => {
  const secretPart = { value: "汇总分块密文内容" };
  await db.ensureBook("summary-part-book", "分块测试书");
  await db.createAnalysisRun({
    id: "analysis-summary-part-secure",
    name: "分块测试",
    bookId: "summary-part-book",
    startChapter: 1,
    endChapter: 1,
    chapterSelection: { mode: "range", chapter_indexes: [1] },
    model: "gpt-5.5",
    reasoningEffort: "medium",
    promptHash: "prompt-hash",
    schemaHash: "schema-hash",
    chapterCount: 1,
    promptSnapshot: db.normalizePromptSettings({})
  });

  await db.saveAnalysisSummaryPart({
    analysisId: "analysis-summary-part-secure",
    partKey: "json.field.batch.001",
    parentKey: "json.field.merge",
    stage: "json_field_batch",
    status: "completed",
    contentHash: "content-hash",
    promptHash: "prompt-hash",
    schemaHash: "schema-hash",
    model: "gpt-5.5",
    reasoningEffort: "low",
    inputSummary: "测试分块",
    result: secretPart
  });

  const meta = db.getAnalysisSummaryPartMetadata("analysis-summary-part-secure", "json.field.batch.001");
  assert.equal(meta.status, "completed");
  assert.equal(meta.has_result, true);
  assert.equal(meta.input_summary, "测试分块");
  assert.deepEqual(await db.decryptAnalysisSummaryPartResult("analysis-summary-part-secure", "json.field.batch.001"), secretPart);
  const dbBytes = await fs.readFile(db.getDbPath());
  assert.equal(dbBytes.includes(Buffer.from(secretPart.value)), false);
});

test("analysis summary parts expose source trace metadata without raw evidence text", async () => {
  await db.saveAnalysisSummaryPart({
    analysisId: "analysis-summary-part-secure",
    partKey: "json.trace.batch.001",
    parentKey: "json.trace.merge",
    stage: "json_field_batch",
    status: "completed",
    contentHash: "trace-content-hash",
    promptHash: "prompt-hash",
    schemaHash: "schema-hash",
    model: "gpt-5.5",
    reasoningEffort: "low",
    inputSummary: "追踪分块",
    traceSummary: {
      field_name: "characters",
      evidence_packet_count: 2,
      source_types: { l2_fact: 1, source_review: 1 },
      chapters: { count: 2, min: 1, max: 8, sample: [1, 8] },
      categories: { character: 2 },
      subjects: ["云筝"]
    },
    result: { characters: [{ name: "云筝" }] }
  });

  const meta = db.getAnalysisSummaryPartMetadata("analysis-summary-part-secure", "json.trace.batch.001");
  assert.equal(meta.trace_summary.evidence_packet_count, 2);
  assert.deepEqual(meta.trace_summary.source_types, { l2_fact: 1, source_review: 1 });
  assert.equal(JSON.stringify(meta.trace_summary).includes("characters"), true);
  assert.equal(JSON.stringify(meta.trace_summary).includes("云筝"), true);
});

test("database diagnostics expose metadata without plaintext chapter content", async () => {
  const secretText = "诊断接口不应泄露的章节正文";
  await db.saveEncryptedChapter({
    bookId: "diagnostic-book",
    chapterIndex: 1,
    title: "诊断章节",
    content: secretText
  });
  const chapter = db.getChapterMetadata("diagnostic-book", 1);
  db.saveL1ChapterIndex({
    bookId: "diagnostic-book",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "不应出现在诊断中的 L1 摘要",
      keywords: ["秘密关键词"],
      entities: ["秘密人物"],
      key_events: [],
      items_places_orgs: [],
      open_questions: [],
      confidence: 0.9
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "diagnostic-book",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "公开主体",
      fact: "不应出现在诊断中的 L2 事实正文",
      evidence: ["不应出现在诊断中的证据摘记"],
      importance: 0.8,
      confidence: 0.8
    }]
  });

  const diagnostics = db.getDatabaseDiagnostics();
  const serialized = JSON.stringify(diagnostics);
  assert.equal(diagnostics.totals.books >= 1, true);
  assert.equal(diagnostics.totals.chapters >= 1, true);
  assert.equal(serialized.includes("diagnostic-book"), true);
  assert.equal(serialized.includes(secretText), false);
  assert.equal(serialized.includes("不应出现在诊断中的 L1 摘要"), false);
  assert.equal(serialized.includes("不应出现在诊断中的 L2 事实正文"), false);
  assert.equal(serialized.includes("不应出现在诊断中的证据摘记"), false);
});

test("binds one book name to each novel id", () => {
  const first = db.ensureBook("named-book", "第一本书");
  assert.equal(first.book_name, "第一本书");
  assert.equal(db.getBookIndexPrompts("named-book").book_id, "named-book");

  const same = db.ensureBook("named-book", "第一本书");
  assert.equal(same.book_name, "第一本书");

  assert.throws(
    () => db.ensureBook("named-book", "另一个名字"),
    /已绑定书名/
  );
});

test("OpenAI request uses Responses API with store false and no background mode", async () => {
  const previousFetch = global.fetch;
  let capturedBody;
  global.fetch = async (_url, request) => {
    capturedBody = JSON.parse(request.body);
    return {
      ok: true,
      json: async () => ({
        id: "resp_test",
        output: [
          {
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  chapter_index: 1,
                  chapter_title: "第一章",
                  summary: "摘要",
                  key_points: [],
                  evidence_notes: []
                })
              }
            ]
          }
        ]
      })
    };
  };

  try {
    const result = await openai.callOpenAIJson({
      model: "gpt-5.5",
      reasoningEffort: "medium",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }],
      schema: openai.chapterResultSchema(),
      schemaName: "chapter_result"
    });
    assert.equal(result.value.summary, "摘要");
    assert.equal(capturedBody.store, false);
    assert.equal(Object.hasOwn(capturedBody, "background"), false);
    assert.equal(capturedBody.model, "gpt-5.5");
    assert.equal(Object.hasOwn(capturedBody, "max_output_tokens"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("OpenAI JSON caller repairs truncated JSON once with store false", async () => {
  const previousFetch = global.fetch;
  const capturedBodies = [];
  global.fetch = async (_url, request) => {
    const body = JSON.parse(request.body);
    capturedBodies.push(body);
    if (capturedBodies.length === 1) {
      return {
        ok: true,
        json: async () => ({
          id: "resp_broken_json",
          output: [{ content: [{ type: "output_text", text: "{\"chapter_index\":1,\"chapter_title\":\"第一章\",\"summary\":\"半截\"" }] }]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: "resp_repaired_json",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          chapter_index: 1,
          chapter_title: "第一章",
          summary: "修复完成",
          key_points: [],
          evidence_notes: []
        }) }] }]
      })
    };
  };

  try {
    const result = await openai.callOpenAIJson({
      model: "gpt-5.5",
      reasoningEffort: "medium",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }],
      schema: openai.chapterResultSchema(),
      schemaName: "chapter_result"
    });
    assert.equal(result.value.summary, "修复完成");
    assert.equal(result.responseId, "resp_broken_json,resp_repaired_json");
    assert.equal(capturedBodies.length, 2);
    assert.equal(capturedBodies[0].store, false);
    assert.equal(capturedBodies[1].store, false);
    assert.equal(Object.hasOwn(capturedBodies[1], "background"), false);
    assert.equal(capturedBodies[1].reasoning.effort, "low");
    assert.equal(capturedBodies[1].text.format.name, "chapter_result_repair");
    assert.equal(JSON.stringify(capturedBodies[1].input).includes("破损 JSON 文本"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("OpenAI text request uses Responses API with store false and no schema format", async () => {
  const previousFetch = global.fetch;
  let capturedBody;
  global.fetch = async (_url, request) => {
    capturedBody = JSON.parse(request.body);
    return {
      ok: true,
      json: async () => ({
        id: "resp_text",
        output: [
          {
            content: [
              {
                type: "output_text",
                text: "纯文本汇总"
              }
            ]
          }
        ]
      })
    };
  };

  try {
    const result = await openai.callOpenAIText({
      model: "gpt-5.5",
      reasoningEffort: "medium",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }]
    });
    assert.equal(result.value, "纯文本汇总");
    assert.equal(capturedBody.store, false);
    assert.equal(Object.hasOwn(capturedBody, "background"), false);
    assert.equal(Object.hasOwn(capturedBody, "text"), false);
    assert.equal(Object.hasOwn(capturedBody, "max_output_tokens"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("OpenAI caller retries without max_output_tokens when upstream rejects it", async () => {
  const previousFetch = global.fetch;
  const capturedBodies = [];
  global.fetch = async (_url, request) => {
    const body = JSON.parse(request.body);
    capturedBodies.push(body);
    if (capturedBodies.length === 1) {
      return {
        ok: false,
        status: 400,
        text: async () => [
          JSON.stringify({ detail: "Unsupported parameter: max_output_tokens" }),
          "event: response.failed",
          "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"upstream_error\",\"message\":\"Upstream request failed\"}}}",
          ""
        ].join("\n")
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        id: "resp_without_max_tokens",
        output: [{ content: [{ type: "output_text", text: "兼容成功" }] }]
      })
    };
  };

  try {
    const result = await openai.callOpenAIText({
      model: "gpt-5.4",
      reasoningEffort: "low",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }],
      maxOutputTokens: 32
    });
    assert.equal(result.value, "兼容成功");
    assert.equal(capturedBodies.length, 2);
    assert.equal(capturedBodies[0].max_output_tokens, 32);
    assert.equal(Object.hasOwn(capturedBodies[1], "max_output_tokens"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("OpenAI caller parses Responses API event stream output text", async () => {
  const previousFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => [
      "event: response.output_item.done",
      "data: {\"id\":\"resp_sse\",\"item\":{\"content\":[{\"type\":\"output_text\",\"text\":\"SSE 汇总成功\"}]}}",
      "",
      "event: response.completed",
      "data: {\"id\":\"resp_sse\"}",
      ""
    ].join("\n")
  });

  try {
    const result = await openai.callOpenAIText({
      model: "gpt-5.4",
      reasoningEffort: "low",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }]
    });
    assert.equal(result.value, "SSE 汇总成功");
    assert.equal(result.responseId, "resp_sse");
  } finally {
    global.fetch = previousFetch;
  }
});

test("OpenAI caller retries transient network failures when configured", async () => {
  const previousFetch = global.fetch;
  const previousMaxRetries = appConfig.config.openai.maxRetries;
  appConfig.config.openai.maxRetries = 2;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (calls < 2) {
      throw new Error("Client network socket disconnected before secure TLS connection was established");
    }
    return {
      ok: true,
      json: async () => ({
        id: "resp_retry_ok",
        output: [{ content: [{ type: "output_text", text: "ok" }] }]
      })
    };
  };

  try {
    const result = await openai.callOpenAIText({
      model: "gpt-5.5",
      reasoningEffort: "low",
      instructions: "test",
      input: [{ role: "user", content: [{ type: "input_text", text: "test" }] }],
      maxOutputTokens: 10
    });
    assert.equal(result.value, "ok");
    assert.equal(calls, 2);
  } finally {
    appConfig.config.openai.maxRetries = previousMaxRetries;
    global.fetch = previousFetch;
  }
});

test("prompt guide generation exposes templates and keeps OpenAI request ZDR-shaped", async () => {
  db.ensureBook("guide-book", "引导测试书");
  const templates = promptGuides.getPromptGuideTemplates();
  assert.equal(templates.l1.scope, "书籍级章节线索规则");
  assert.equal(templates.l1.steps.map((step) => step.title).join(","), "范围,取舍");
  assert.equal(templates.l2.steps.map((step) => step.title).join(","), "范围,规则");
  assert.equal(templates.indexgroup.scope, "书籍级事实索引");
  assert.equal(templates.indexgroup.steps.map((step) => step.title).join(","), "用途,边界");
  assert.equal(templates.analysis.scope, "书籍级分析模板");
  assert.equal(templates.analysis.steps.map((step) => step.title).join(","), "用途,输出");
  assert.equal(templates.analysisOptimization.label, "分析模板优化");
  assert.equal(templates.analysisOptimization.steps.length, 1);
  assert.equal(templates.analysisOptimization.builtInPrompt.includes("优化一条已经存在"), true);
  for (const template of Object.values(templates)) {
    for (const step of template.steps) {
      assert.equal(step.placeholder.includes("例如"), false);
      assert.equal(step.placeholder.includes("："), false);
      assert.equal(step.placeholder.length > 12, true);
    }
  }

  const previousFetch = global.fetch;
  let capturedBody;
  global.fetch = async (url, request) => {
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    capturedBody = JSON.parse(request.body);
    return {
      ok: true,
      json: async () => ({
        id: "resp_prompt_guide",
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              title_suggestion: "人物关系分析",
              prompt_suggestion: "请基于 L2 事实分析人物关系。",
              rationale: "围绕用户目标生成。",
              usage_notes: ["套用后手动保存。"],
              quality_checklist: ["目标清晰。"]
            })
          }]
        }]
      })
    };
  };

  try {
    const result = await promptGuides.generatePromptGuideSuggestion({
      type: "analysis",
      book_id: "guide-book",
      answers: [{ id: "use_case", answer: "分析人物关系" }]
    });
    assert.equal(result.suggestion.title_suggestion, "人物关系分析");
    assert.equal(result.suggestion.prompt_suggestion, "请基于 L2 事实分析人物关系。");
    assert.equal(capturedBody.store, false);
    assert.equal(Object.hasOwn(capturedBody, "background"), false);
    assert.equal(capturedBody.text.format.name, "prompt_guide_result");
    assert.equal(JSON.stringify(capturedBody.input).includes("引导测试书"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("index group guide is available and generates specialized L2 prompt", async () => {
  db.ensureBook("guide-index-group-book", "索引组引导书");
  const previousFetch = global.fetch;
  let capturedBody;
  global.fetch = async (url, request) => {
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    capturedBody = JSON.parse(request.body);
    return {
      ok: true,
      json: async () => ({
        id: "resp_index_group_guide",
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              title_suggestion: "修炼法宝",
              prompt_suggestion: "请只提取修炼体系、境界变化、法宝武器和本命物相关 L2 事实。",
              rationale: "触发词包括修炼、境界、功法、法宝、武器、本命物。",
              usage_notes: ["如果还要人物关系，建议另建索引组。"],
              quality_checklist: ["边界清晰。"]
            })
          }]
        }]
      })
    };
  };

  try {
    const result = await promptGuides.generatePromptGuideSuggestion({
      type: "indexgroup",
      book_id: "guide-index-group-book",
      answers: [{ id: "group_goal", answer: "修炼体系和法宝武器" }]
    });
    assert.equal(result.type, "indexgroup");
    assert.equal(result.template.scope, "书籍级事实索引");
    assert.equal(result.suggestion.title_suggestion, "修炼法宝");
    assert.equal(result.suggestion.prompt_suggestion.includes("L2 事实"), true);
    assert.equal(JSON.stringify(capturedBody.input).includes("事实索引创建引导"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis prompt optimization keeps OpenAI request ZDR-shaped and includes current prompt", async () => {
  db.ensureBook("guide-opt-book", "优化测试书");
  const previousFetch = global.fetch;
  let capturedBody;
  global.fetch = async (url, request) => {
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    capturedBody = JSON.parse(request.body);
    return {
      ok: true,
      json: async () => ({
        id: "resp_prompt_optimize",
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              title_suggestion: "轻量人物形象分析",
              prompt_suggestion: "只输出角色、身份和形象描述。",
              rationale: "按优化诉求收窄字段。",
              usage_notes: ["套用后保存。"],
              quality_checklist: ["字段足够轻。"]
            })
          }]
        }]
      })
    };
  };

  try {
    const result = await promptGuides.optimizeAnalysisPromptSuggestion({
      book_id: "guide-opt-book",
      current_prompt: "当前 Prompt：输出角色关系和证据。",
      optimization_request: "删掉关系和证据，只保留形象字段。"
    });
    assert.equal(result.suggestion.title_suggestion, "轻量人物形象分析");
    assert.equal(result.suggestion.prompt_suggestion, "只输出角色、身份和形象描述。");
    assert.equal(capturedBody.store, false);
    assert.equal(Object.hasOwn(capturedBody, "background"), false);
    assert.equal(capturedBody.text.format.name, "prompt_optimization_result");
    const inputText = JSON.stringify(capturedBody.input);
    assert.equal(inputText.includes("优化测试书"), true);
    assert.equal(inputText.includes("当前 Prompt：输出角色关系和证据。"), true);
    assert.equal(inputText.includes("删掉关系和证据，只保留形象字段。"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("task lifecycle supports pause, resume, and cancel states", async () => {
  const task = tasks.createTask("test-lifecycle");
  tasks.markTaskRunning(task);

  const paused = tasks.pauseTask(task.id);
  assert.equal(paused.status, "paused");

  let resumed = false;
  const waiting = tasks.waitIfPaused(task).then(() => {
    resumed = true;
  });
  setTimeout(() => tasks.resumeTask(task.id), 30);
  await waiting;
  assert.equal(resumed, true);
  assert.equal(task.status, "running");

  const cancelled = tasks.cancelTask(task.id);
  assert.equal(cancelled.status, "cancelled");
  assert.throws(() => tasks.assertNotCancelled(task), /任务已取消/);
});

test("task estimate uses processed units and excludes paused time", async () => {
  const task = tasks.createTask("test-estimate");
  tasks.markTaskRunning(task, {
    progress: {
      total: 5,
      completed: 0,
      failed: 0,
      skipped: 0,
      current: "开始"
    }
  });

  await new Promise((resolve) => setTimeout(resolve, 25));
  tasks.updateTask(task, {
    progress: {
      ...task.progress,
      completed: 1,
      current: "完成 1"
    }
  });
  const firstEstimate = tasks.publicTask(task).estimate;
  assert.equal(firstEstimate.processed, 1);
  assert.equal(firstEstimate.total, 5);
  assert.equal(firstEstimate.remainingMs > 0, true);

  tasks.pauseTask(task.id);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const pausedEstimate = tasks.publicTask(task).estimate;
  tasks.resumeTask(task.id);

  await new Promise((resolve) => setTimeout(resolve, 20));
  tasks.updateTask(task, {
    progress: {
      ...task.progress,
      skipped: 2,
      current: "跳过 2"
    }
  });
  const afterSkipEstimate = tasks.publicTask(task).estimate;
  assert.equal(afterSkipEstimate.processed, 3);
  assert.equal(afterSkipEstimate.elapsedMs < pausedEstimate.elapsedMs + 45, true);
  assert.equal(afterSkipEstimate.sampleSize > 0, true);
});

test("generates output JSON Schema from table fields", () => {
  const prompt = db.normalizePromptSettings({
    schema_mode: "fields",
    schema_fields: [
      { name: "role_name", label: "角色名", type: "string", required: true, description: "角色名称" },
      { name: "chapter_refs", label: "章节", type: "integer[]", required: true, description: "相关章节" },
      { name: "confidence", label: "置信度", type: "number", required: false, description: "0-1" }
    ]
  });
  const schema = JSON.parse(prompt.output_schema);

  assert.equal(prompt.schema_mode, "fields");
  assert.equal(prompt.schema_fields.length, 3);
  assert.equal(schema.properties.items.items.properties.role_name.type, "string");
  assert.equal(schema.properties.items.items.properties.chapter_refs.items.type, "integer");
  assert.deepEqual(schema.properties.items.items.required, ["role_name", "chapter_refs"]);
});

test("infers result tables from default and custom JSON result shapes", () => {
  const defaultTables = schemaTools.tableViewsFromJson({
    title: "人物汇总",
    summary: "摘要",
    items: [
      { name: "陈平安", chapters: [1, 2], confidence: 0.9 },
      { name: "齐静春", chapters: [3], note: "先生" }
    ],
    failed_chapters: []
  });
  assert.equal(defaultTables[0].key, "items");
  assert.deepEqual(defaultTables[0].columns.map((column) => column.key), ["name", "chapters", "confidence", "note"]);
  assert.equal(defaultTables[0].rows.length, 2);

  const customTables = schemaTools.tableViewsFromJson({
    roles: [{ name: "陈平安", identity: "少年" }],
    world_rules: ["规矩一", "规矩二"],
    note: "按自定义 JSON 输出"
  });
  assert.equal(customTables.length, 2);
  assert.equal(customTables.some((table) => table.key === "roles" && table.columns.some((column) => column.key === "identity")), true);
  assert.equal(customTables.some((table) => table.key === "world_rules" && table.columns[0].key === "value"), true);

  const stringTables = schemaTools.tableViewsFromJson(JSON.stringify([{ name: "宁姚", chapters: [10] }]));
  assert.equal(stringTables[0].rows[0].name, "宁姚");
  assert.deepEqual(schemaTools.tableViewsFromJson("纯文本结果"), []);
});

test("infers readable tables from nested dossier JSON result shapes", () => {
  const tables = schemaTools.tableViewsFromJson({
    book_name: "剑来",
    topic: "飞剑初一设定集",
    target_item: "初一",
    sword: {
      name: "初一",
      core_profile: "初一是陈平安飞剑体系中的重要飞剑。",
      appearance: {
        after_refine: "如小小白虹，剑身纤细。",
        field_evidence_refs: ["json.sword.batch.001"]
      },
      origin: {
        text: "与陈平安早期飞剑谱系相关。"
      },
      classic_records: [
        { chapter: 221, summary: "初一参与关键战斗。" }
      ]
    },
    global_uncertainties: [
      { value: "来源存在信息不足。" }
    ]
  });

  assert.equal(tables.some((table) => table.key === "sword"), true);
  assert.equal(tables.some((table) => table.key === "global_uncertainties"), true);
  const swordTable = tables.find((table) => table.key === "sword");
  assert.deepEqual(swordTable.columns.map((column) => column.key), ["field", "value"]);
  assert.equal(swordTable.rows.some((row) => row.field === "外形 / 炼化后" && row.value === "如小小白虹，剑身纤细。"), true);
  assert.equal(swordTable.rows.some((row) => row.field === "来源 / text" && row.value === "与陈平安早期飞剑谱系相关。"), true);
  assert.equal(swordTable.rows.some((row) => row.field === "经典记录" && row.value.includes("初一参与关键战斗")), true);
});

test("builds Excel workbook XML from parsed JSON result tables", () => {
  const xml = schemaTools.excelWorkbookXmlFromJson({
    target_item: "初一",
    sword: {
      name: "初一",
      core_profile: "初一 & 十五 <本命飞剑>",
      appearance: {
        after_refine: "如小小白虹，剑身纤细。"
      }
    },
    global_uncertainties: [
      { value: "来源信息不足。" }
    ]
  }, { title: "飞剑初一" });

  assert.equal(xml.includes('<Worksheet ss:Name="飞剑设定">'), true);
  assert.equal(xml.includes('<Worksheet ss:Name="整体不确定性">'), true);
  assert.equal(xml.includes('<Data ss:Type="String">外形 / 炼化后</Data>'), true);
  assert.equal(xml.includes("初一 &amp; 十五 &lt;本命飞剑&gt;"), true);
  assert.equal(schemaTools.excelWorkbookXmlFromJson("纯文本结果"), "");
});

test("builds L1 window ranges and reports coverage with stale indexes", async () => {
  assert.deepEqual(db.buildAlignedWindowRanges(1, 25, 10), [
    { startChapter: 1, endChapter: 10 },
    { startChapter: 11, endChapter: 20 },
    { startChapter: 21, endChapter: 30 }
  ]);
  assert.deepEqual(db.buildAlignedWindowRanges(8, 12, 10), [
    { startChapter: 1, endChapter: 10 },
    { startChapter: 11, endChapter: 20 }
  ]);

  await db.saveEncryptedChapter({
    bookId: "book-l1-coverage",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });
  await db.saveEncryptedChapter({
    bookId: "book-l1-coverage",
    chapterIndex: 2,
    title: "第二章",
    content: "第二章正文"
  });
  const chapterOne = db.getChapterMetadata("book-l1-coverage", 1);
  const chapterTwo = db.getChapterMetadata("book-l1-coverage", 2);

  db.saveL1ChapterIndex({
    bookId: "book-l1-coverage",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapterOne.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "第一章索引",
      keywords: ["第一章"],
      entities: ["角色甲"],
      key_events: ["事件甲"],
      items_places_orgs: [],
      open_questions: [],
      confidence: 0.9
    }
  });
  db.saveL1ChapterIndex({
    bookId: "book-l1-coverage",
    chapterIndex: 2,
    status: "failed",
    sourceHmac: chapterTwo.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    errorSummary: "测试失败"
  });
  db.saveL1WindowIndex({
    bookId: "book-l1-coverage",
    windowStart: 1,
    windowEnd: 10,
    status: "completed",
    sourceHmac: `1:${chapterOne.content_hmac}`,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "窗口索引",
      timeline: [],
      entity_changes: [],
      relationship_changes: [],
      foreshadowing: [],
      covered_chapters: [1],
      missing_chapters: [2],
      confidence: 0.8
    }
  });

  const coverage = db.getL1Coverage({
    bookId: "book-l1-coverage",
    startChapter: 1,
    endChapter: 2,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    windowSize: 10
  });
  assert.equal(coverage.chapters.completed, 1);
  assert.equal(coverage.chapters.failed, 1);
  assert.equal(coverage.windows.completed, 1);

  await db.saveEncryptedChapter({
    bookId: "book-l1-coverage",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文-修订"
  });
  const staleCoverage = db.getL1Coverage({
    bookId: "book-l1-coverage",
    startChapter: 1,
    endChapter: 2,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    windowSize: 10
  });
  assert.equal(staleCoverage.chapters.outdated, 1);
  assert.equal(staleCoverage.windows.outdated, 1);
});

test("builds chapter-only L1 indexes, skips fresh indexes, and keeps OpenAI requests ZDR-shaped", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l1-task",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });
  await db.saveEncryptedChapter({
    bookId: "book-l1-task",
    chapterIndex: 2,
    title: "第二章",
    content: "第二章正文"
  });

  const previousFetch = global.fetch;
  let responseCalls = 0;
  const capturedBodies = [];

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }

    responseCalls += 1;
    const body = JSON.parse(request.body);
    capturedBodies.push(body);
    const outputValue = {
      route_schema_version: "l1-route-v1",
      route_entities: [{ name: "角色", type: "character", aliases: ["别名"], role: "主体", note: "章节主体" }],
      route_keywords: ["关键词"],
      signals: [{ category: "character", strength: 0.8, entities: ["角色"], keywords: ["关键词"], reason: "角色信号" }],
      category_scores: {
        character: 0.8,
        relationship: 0,
        cultivation: 0,
        force: 0,
        item: 0,
        location: 0,
        event: 0,
        foreshadowing: 0,
        other: 0
      }
    };
    return {
      ok: true,
      json: async () => ({
        id: `resp_l1_${responseCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify(outputValue) }] }]
      })
    };
  };

  try {
    const task = workflows.startL1IndexTask({
      book_id: "book-l1-task",
      start_chapter: 1,
      end_chapter: 2
    });
    await waitForTask(task);
    assert.equal(task.status, "completed");
    assert.equal(responseCalls, 2);
    const savedIndex = db.getL1ChapterIndex("book-l1-task", 1);
    assert.equal(savedIndex.route_schema_version, "l1-route-v1");
    assert.equal(savedIndex.route_entities[0].name, "角色");
    assert.equal(savedIndex.route_keywords[0], "关键词");
    assert.equal(savedIndex.signals[0].category, "character");
    assert.equal(savedIndex.category_scores.character, 0.8);
    assert.equal(savedIndex.summary, "");
    assert.equal(db.getL1WindowIndex("book-l1-task", 1, 10), null);
    assert.equal(capturedBodies.every((body) => body.store === false), true);
    assert.equal(capturedBodies.every((body) => !Object.hasOwn(body, "background")), true);
    assert.equal(capturedBodies.every((body) => body.text?.format?.type === "json_schema"), true);
    assert.equal(capturedBodies.every((body) => body.text?.format?.name === "l1_chapter_index"), true);

    const skipped = workflows.startL1IndexTask({
      book_id: "book-l1-task",
      start_chapter: 1,
      end_chapter: 2
    });
    await waitForTask(skipped);
    assert.equal(skipped.progress.skipped, 2);
    assert.equal(responseCalls, 2);
  } finally {
    global.fetch = previousFetch;
  }
});

test("stores L2 facts with encrypted fact content and reports coverage", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l2-storage",
    chapterIndex: 1,
    title: "第一章",
    content: "陈平安得到木剑。"
  });
  const chapter = db.getChapterMetadata("book-l2-storage", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-l2-storage",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "陈平安",
      aliases: ["少年"],
      tags: ["木剑"],
      related_entities: ["木剑"],
      fact_type: "item_gain",
      fact: "陈平安得到木剑。",
      evidence: ["得到木剑"],
      importance: 0.8,
      confidence: 0.9
    }]
  });

  const facts = await db.listL2Facts({
    bookId: "book-l2-storage",
    startChapter: 1,
    endChapter: 1,
    categories: ["character"],
    entity: "陈平安"
  });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].fact, "陈平安得到木剑。");
  assert.equal(facts[0].entity, "陈平安");
  const coverage = db.getL2Coverage({
    bookId: "book-l2-storage",
    startChapter: 1,
    endChapter: 1,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1"
  });
  assert.equal(coverage.chapters.completed, 1);
  assert.equal(coverage.chapters.facts, 1);
  const dbBytes = await fs.readFile(db.getDbPath());
  assert.equal(dbBytes.includes(Buffer.from("陈平安得到木剑。")), false);
});

test("appends historical rescan facts without replacing chapter facts", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l2-history-append",
    chapterIndex: 1,
    title: "历史回扫",
    content: "测试异兽出现。"
  });
  const chapter = db.getChapterMetadata("book-l2-history-append", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-l2-history-append",
    indexGroupKey: "magical-creatures",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "dify:l2:v1",
    promptHash: "history-prompt",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "magical_creature",
      entity: "测试异兽",
      fact_type: "classification",
      fact: "测试异兽被确认属于异兽。",
      evidence: ["异兽"],
      importance: 0.9,
      confidence: 0.9
    }]
  });
  await db.appendL2ChapterFacts({
    bookId: "book-l2-history-append",
    indexGroupKey: "magical-creatures",
    chapterIndex: 1,
    sourceHmac: chapter.content_hmac,
    model: "dify:l2:v1",
    promptHash: "history-prompt",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "magical_creature",
      entity: "测试异兽",
      fact_type: "appearance",
      fact: "测试异兽通体土黄。",
      evidence: ["通体土黄"],
      importance: 0.7,
      confidence: 0.8
    }]
  });
  const facts = await db.listL2Facts({
    bookId: "book-l2-history-append",
    indexGroupKeys: ["magical-creatures"],
    startChapter: 1,
    endChapter: 1
  });
  assert.equal(facts.length, 2);
  assert.deepEqual(facts.map((fact) => fact.fact_type).sort(), ["appearance", "classification"]);
});

test("persists specialized magical creature facts with their declared category", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-magical-category",
    chapterIndex: 1,
    title: "白鹿",
    content: "白鹿主动认主。"
  });
  const group = db.createBookIndexGroup("book-magical-category", {
    group_key: "magical-creatures",
    name: "神奇生物",
    category_scope: ["magical_creature"],
    l2_index_prompt: "只提取神奇生物。"
  });
  const chapter = db.getChapterMetadata("book-magical-category", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-magical-category",
    indexGroupKey: group.group_key,
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "dify:l2:v1",
    promptHash: group.l2_index_prompt_hash,
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "magical_creature",
      entity: "白鹿",
      tags: ["神奇生物", "异兽", "白鹿"],
      fact_type: "classification",
      fact: "白鹿被原文明确称为祥瑞异兽。",
      evidence: ["白鹿主动认主。"],
      importance: 0.9,
      confidence: 0.95
    }]
  });

  const facts = await db.listL2Facts({
    bookId: "book-magical-category",
    indexGroupKeys: [group.group_key],
    startChapter: 1,
    endChapter: 1,
    categories: ["magical_creature"]
  });
  assert.deepEqual(group.category_scope, ["magical_creature"]);
  assert.equal(facts.length, 1);
  assert.equal(facts[0].category, "magical_creature");
});

test("magical creature index rejects ineligible Dify facts before storage", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-magical-admission",
    chapterIndex: 1,
    title: "资格校验",
    content: "白鹿主动认主，铁匠正在打铁。"
  });
  const group = db.createBookIndexGroup("book-magical-admission", {
    group_key: "magical-creatures",
    name: "神奇生物",
    category_scope: ["magical_creature"],
    l2_index_prompt: "只提取神奇生物。"
  });

  const previousFetch = global.fetch;
  const previousProvider = appConfig.config.indexing.l2Provider;
  appConfig.config.indexing.l2Provider = "dify";
  global.fetch = async (url, _request = {}) => {
    if (String(url).includes("/parameters")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ user_input_form: [] }) };
    }
    if (!String(url).includes("/workflows/run")) throw new Error(`Unexpected fetch URL: ${url}`);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: {
          outputs: {
            result: JSON.stringify({
              facts: [
                {
                  category: "other",
                  entity: "阮师傅",
                  tags: ["神奇生物", "器物成精", "铁匠"],
                  fact_type: "classification",
                  fact: "阮师傅是普通铁匠，未说明其为器物成精。",
                  evidence: ["原文称其为铁匠。"],
                  importance: 0.8,
                  confidence: 0.9,
                  scope_eligible: false,
                  scope_basis: ""
                },
                {
                  category: "magical_creature",
                  entity: "锈剑条",
                  tags: ["神奇生物", "器物成精", "剑类器物"],
                  fact_type: "status_change",
                  fact: "本章未说明锈剑条具有独立灵智或化形能力。",
                  evidence: ["仅描述其镇压功能。"],
                  importance: 0.7,
                  confidence: 0.8,
                  scope_eligible: false,
                  scope_basis: ""
                },
                {
                  category: "other",
                  entity: "白鹿",
                  tags: ["神奇生物", "异兽", "白鹿"],
                  fact_type: "classification",
                  fact: "白鹿被原文明确称为祥瑞异兽，并主动认主。",
                  evidence: ["白鹿主动走出山野大泽认主。"],
                  importance: 0.95,
                  confidence: 0.98,
                  scope_eligible: true,
                  scope_basis: "explicit_nonhuman_species"
                }
              ]
            })
          }
        }
      })
    };
  };

  try {
    const task = workflows.startL2IndexTask({
      book_id: "book-magical-admission",
      index_group_key: group.group_key,
      start_chapter: 1,
      end_chapter: 1,
      force: true
    });
    await waitForTask(task);
    const facts = await db.listL2Facts({
      bookId: "book-magical-admission",
      indexGroupKeys: [group.group_key],
      startChapter: 1,
      endChapter: 1
    });
    assert.equal(task.status, "completed");
    assert.deepEqual(facts.map((fact) => fact.entity), ["白鹿"]);
    assert.equal(facts[0].category, "magical_creature");
    assert.ok(task.events.some((event) => event.message === "章节 1 生成 3 条，准入 1 条。"));
  } finally {
    global.fetch = previousFetch;
    appConfig.config.indexing.l2Provider = previousProvider;
  }
});

test("stores and recalls verified magical creature subjects across chapters", () => {
  db.upsertL2Subject({
    bookId: "book-magical-subject-memory",
    indexGroupKey: "magical-creatures",
    subjectKey: "测试异兽",
    canonicalName: "测试异兽",
    aliases: ["测试别名"],
    creatureType: "异兽",
    originalForm: "自然繁衍的测试异兽",
    qualificationChapter: 11,
    qualificationBasis: "explicit_nonhuman_species",
    qualificationEvidence: ["原文明确其为异兽"],
    confidence: 0.96
  });

  assert.deepEqual(db.listL2Subjects({
    bookId: "book-magical-subject-memory",
    indexGroupKey: "magical-creatures",
    chapterIndex: 12,
    terms: ["测试异兽"]
  }), [{
    subject_key: "测试异兽",
    canonical_name: "测试异兽",
    aliases: ["测试别名"],
    creature_type: "异兽",
    original_form: "自然繁衍的测试异兽",
    qualification_chapter: 11,
    qualification_basis: "explicit_nonhuman_species",
    qualification_evidence: ["原文明确其为异兽"],
    confidence: 0.96
  }]);

  const inherited = workflows.admitL2FactsForIndexGroup([{
    category: "magical_creature",
    entity: "测试别名",
    aliases: [],
    related_entities: [],
    fact_type: "event_record",
    fact: "测试异兽在本章参与了一次行动。",
    evidence: ["章节中出现测试别名"],
    scope_eligible: false,
    scope_basis: ""
  }], { category_scope: ["magical_creature"] }, db.listL2Subjects({
    bookId: "book-magical-subject-memory",
    indexGroupKey: "magical-creatures",
    chapterIndex: 12,
    terms: ["测试别名"]
  }));
  assert.equal(inherited.facts.length, 1);
  assert.equal(inherited.facts[0].identity_basis, "prior_verified_subject");
});

test("magical creature admission rejects sentient artifacts without biological transformation evidence", async () => {
  const group = db.createBookIndexGroup("book-magical-artifact-gate", {
    group_key: "magical-creatures",
    name: "神奇生物",
    category_scope: ["magical_creature"],
    l2_index_prompt: "只提取神奇生物。"
  });
  const admission = workflows.admitL2FactsForIndexGroup([{
      category: "magical_creature",
      entity: "飞剑",
      fact_type: "intelligence",
      fact: "飞剑具有独立意识。",
      evidence: ["飞剑有灵。"],
      scope_eligible: true,
      scope_basis: "explicit_sentience",
      transformation_eligible: false
    }], group);
  assert.equal(admission.facts.length, 0);
});

test("magical creature admission rejects artifact names even when the model marks them as nonhuman", () => {
  const group = { category_scope: ["magical_creature"] };
  const admission = workflows.admitL2FactsForIndexGroup([{
    category: "magical_creature",
    entity: "符箓",
    fact_type: "classification",
    fact: "符箓被描述为具有灵性并能自行飞行。",
    evidence: ["符箓自行飞行"],
    scope_eligible: true,
    scope_basis: "explicit_nonhuman_species",
    transformation_eligible: false
  }], group);
  assert.equal(admission.facts.length, 0);
  assert.equal(admission.candidateFacts.length, 0);
});

test("magical creature admission does not trust a fabricated artifact transformation flag", () => {
  const admission = workflows.admitL2FactsForIndexGroup([{
    category: "magical_creature",
    entity: "飞剑",
    fact_type: "classification",
    fact: "飞剑具有独立灵智和生物化形能力。",
    evidence: ["飞剑会飞行并执行命令。"],
    scope_eligible: true,
    scope_basis: "explicit_transformation",
    transformation_eligible: true,
    creature_type: "器物成精"
  }], { category_scope: ["magical_creature"] });
  assert.equal(admission.facts.length, 0);
});

test("historical rescan helpers reject negative facts and generic subject aliases", () => {
  assert.equal(workflows.isHistoricalRescanFactUsable({
    entity: "飞剑",
    fact_type: "identity_clue",
    fact: "本章未直接出现飞剑，仅作为历史主体保留候选。",
    evidence: ["本章正文未提及飞剑"]
  }), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("飞剑"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("白衣女子"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("妇人"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("美妇人"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("那婆娘"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("许夫人"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("上五境精魅"), false);
  assert.equal(workflows.isHistoricalRescanSubjectName("四脚蛇"), true);
});

test("historical subject inheritance does not trust generic aliases", () => {
  const admission = workflows.admitL2FactsForIndexGroup([{
    category: "magical_creature",
    entity: "妇人",
    aliases: [],
    related_entities: [],
    fact_type: "event_record",
    fact: "妇人在本章取走一件宝甲。",
    evidence: ["妇人取走宝甲"],
    scope_eligible: false,
    scope_basis: ""
  }], { category_scope: ["magical_creature"] }, [{
    canonical_name: "酡颜夫人",
    subject_key: "酡颜夫人",
    aliases: ["妇人"]
  }]);
  assert.equal(admission.facts.length, 0);
});

test("extracts an embedded named creature as an independent candidate subject", () => {
  const expanded = workflows.expandEmbeddedMagicalCreatureFacts([{
    category: "magical_creature",
    entity: "稚圭",
    fact_type: "event_record",
    fact: "稚圭回到院子后，一条四脚蛇从角落窜出爬到她脚边，被她一脚踢飞。",
    evidence: ["一条四脚蛇从角落窜出"],
    scope_eligible: false,
    scope_basis: ""
  }]);
  assert.equal(expanded.length, 2);
  assert.deepEqual(expanded[1], {
    category: "magical_creature",
    entity: "四脚蛇",
    aliases: [],
    tags: ["候选主体"],
    related_entities: ["稚圭"],
    fact_type: "identity_clue",
    fact: "当前章节出现四脚蛇，并记录其与稚圭发生接触；当前证据不足以确认其属于神奇生物。",
    evidence: ["一条四脚蛇从角落窜出"],
    importance: 0.45,
    confidence: 0.55,
    scope_eligible: false,
    scope_basis: "",
    transformation_eligible: false,
    creature_type: "",
    original_form: "",
    subject_key: "四脚蛇",
    identity_basis: "current_chapter"
  });
});

test("magical creature candidate retention excludes ordinary people and artifacts", () => {
  const result = workflows.admitL2FactsForIndexGroup([
    {
      category: "character",
      entity: "年轻剑客",
      fact_type: "identity_clue",
      fact: "年轻剑客在街上行走。",
      evidence: ["年轻剑客"],
      scope_eligible: false,
      scope_basis: ""
    },
    {
      category: "item",
      entity: "符箓",
      fact_type: "event_record",
      fact: "符箓被用于劈开石台。",
      evidence: ["符箓"],
      scope_eligible: false,
      scope_basis: ""
    },
    {
      category: "other",
      entity: "测试异兽",
      fact_type: "identity_clue",
      fact: "本章只出现测试异兽的名称，尚不足以确认其类别。",
      evidence: ["测试异兽"],
      scope_eligible: false,
      scope_basis: ""
    }
  ], { category_scope: ["magical_creature"] });

  assert.deepEqual(result.candidateFacts.map((fact) => fact.entity), ["测试异兽"]);
});

test("magical creature candidates exclude named materials and structures", () => {
  const result = workflows.admitL2FactsForIndexGroup([
    ...["山魈茶壶", "祖荫槐叶", "十二脚牌坊", "蛇胆石"].map((entity) => ({
      category: "other",
      entity,
      fact_type: "identity_clue",
      fact: `${entity}在本章出现。`,
      evidence: [entity],
      scope_eligible: false,
      scope_basis: ""
    })),
    {
      category: "other",
      entity: "四脚蛇",
      fact_type: "identity_clue",
      fact: "四脚蛇头顶生角，行动异常，当前证据不足。",
      evidence: ["头顶生角"],
      scope_eligible: false,
      scope_basis: ""
    }
  ], { category_scope: ["magical_creature"] });
  assert.deepEqual(result.candidateFacts.map((fact) => fact.entity), ["四脚蛇"]);
});

test("magical creature admission rejects tentative human similes without nonhuman evidence", () => {
  const result = workflows.admitL2FactsForIndexGroup([{
    category: "magical_creature",
    entity: "青衣少女",
    fact_type: "classification",
    fact: "青衣少女看起来像一头年幼狐魅，但本章没有说明其本体。",
    evidence: ["像一头年幼狐魅"],
    scope_eligible: true,
    scope_basis: "explicit_nonhuman_species"
  }], { category_scope: ["magical_creature"] });
  assert.equal(result.facts.length, 0);
});

test("magical creature candidate retention excludes ordinary animals and named sword artifacts", () => {
  const result = workflows.admitL2FactsForIndexGroup([
    {
      category: "item",
      entity: "锈剑条",
      fact_type: "identity_clue",
      fact: "锈剑条在本章出现。",
      evidence: ["锈剑条"],
      scope_eligible: false,
      scope_basis: ""
    },
    {
      category: "other",
      entity: "来福",
      tags: ["狗", "普通动物", "年老"],
      fact_type: "identity_clue",
      fact: "来福是一条年老的普通狗。",
      evidence: ["年老的狗"],
      scope_eligible: false,
      scope_basis: ""
    },
    {
      category: "other",
      entity: "小蛟",
      tags: ["异兽", "水族"],
      fact_type: "identity_clue",
      fact: "小蛟在本章短暂出现，尚未确认其完整来历。",
      evidence: ["小蛟"],
      scope_eligible: false,
      scope_basis: ""
    }
  ], { category_scope: ["magical_creature"] });
  assert.deepEqual(result.candidateFacts.map((fact) => fact.entity), ["小蛟"]);
});

test("verified magical creature subjects are isolated by L2 prompt hash", () => {
  db.upsertL2Subject({
    bookId: "book-magical-subject-prompt-isolation",
    indexGroupKey: "magical-creatures",
    subjectKey: "旧版本主体",
    canonicalName: "旧版本主体",
    qualificationChapter: 1,
    qualificationBasis: "explicit_nonhuman_species",
    qualificationEvidence: ["旧版本证据"],
    promptHash: "prompt-old"
  });
  db.upsertL2Subject({
    bookId: "book-magical-subject-prompt-isolation",
    indexGroupKey: "magical-creatures",
    subjectKey: "新版本主体",
    canonicalName: "新版本主体",
    qualificationChapter: 2,
    qualificationBasis: "explicit_nonhuman_species",
    qualificationEvidence: ["新版本证据"],
    promptHash: "prompt-new"
  });

  assert.deepEqual(
    db.listL2Subjects({
      bookId: "book-magical-subject-prompt-isolation",
      indexGroupKey: "magical-creatures",
      promptHash: "prompt-new"
    }).map((subject) => subject.canonical_name),
    ["新版本主体"]
  );

  db.upsertL2Subject({
    bookId: "book-magical-subject-prompt-isolation",
    indexGroupKey: "magical-creatures",
    subjectKey: "新版本主体",
    canonicalName: "新版本主体",
    qualificationChapter: 3,
    qualificationBasis: "explicit_transformation",
    qualificationEvidence: ["新版本补充证据"],
    promptHash: "prompt-newer"
  });
  assert.equal(db.listL2Subjects({
    bookId: "book-magical-subject-prompt-isolation",
    indexGroupKey: "magical-creatures",
    promptHash: "prompt-new"
  }).length, 0);
  assert.equal(db.listL2Subjects({
    bookId: "book-magical-subject-prompt-isolation",
    indexGroupKey: "magical-creatures",
    promptHash: "prompt-newer"
  }).length, 1);
});

test("keeps uncertain magical creature facts as candidates and promotes them after subject verification", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-magical-candidate-replay",
    chapterIndex: 1,
    title: "候选主体",
    content: "章节只提到测试异兽的名字。"
  });
  const chapter = db.getChapterMetadata("book-magical-candidate-replay", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-magical-candidate-replay",
    indexGroupKey: "magical-creatures",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "dify:l2:v1",
    promptHash: "candidate-prompt",
    schemaVersion: "l2-facts-v1",
    facts: [],
    candidateFacts: [{
      category: "magical_creature",
      entity: "测试异兽",
      aliases: ["测试别名"],
      fact_type: "identity_clue",
      fact: "本章只出现测试异兽的名称，尚不足以确认其类别。",
      evidence: ["测试异兽"],
      importance: 0.7,
      confidence: 0.4
    }]
  });

  assert.equal((await db.listL2Facts({
    bookId: "book-magical-candidate-replay",
    indexGroupKeys: ["magical-creatures"],
    startChapter: 1,
    endChapter: 1
  })).length, 0);

  const promoted = db.promoteL2CandidateFacts({
    bookId: "book-magical-candidate-replay",
    indexGroupKey: "magical-creatures",
    canonicalName: "测试异兽",
    aliases: ["测试别名"]
  });
  assert.equal(promoted, 1);
  const facts = await db.listL2Facts({
    bookId: "book-magical-candidate-replay",
    indexGroupKeys: ["magical-creatures"],
    startChapter: 1,
    endChapter: 1
  });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].review_source, "index");
});

test("L2 index groups isolate statuses, facts, and prompt bindings", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l2-groups",
    chapterIndex: 1,
    title: "第一章",
    content: "云筝得到灵剑并加入宗门。"
  });
  const group = db.createBookIndexGroup("book-l2-groups", {
    group_key: "items-forces",
    name: "法宝势力",
    description: "只提取法宝与宗门势力事实",
    trigger_keywords: ["灵剑", "宗门"],
    category_scope: ["item", "force"],
    l2_index_prompt: "只提取法宝、武器、宗门势力事实。"
  });
  assert.equal(group.group_key, "items-forces");
  assert.equal(db.listBookIndexGroups("book-l2-groups").some((entry) => entry.group_key === "base"), true);
  assert.equal(db.listBookIndexGroups("book-l2-groups").some((entry) => entry.group_key === "items-forces"), true);

  const chapter = db.getChapterMetadata("book-l2-groups", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-l2-groups",
    indexGroupKey: "base",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "base-hash",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "云筝",
      fact_type: "appearance",
      fact: "云筝出场。",
      evidence: ["云筝"],
      importance: 0.7,
      confidence: 0.9
    }]
  });
  await db.saveL2ChapterFacts({
    bookId: "book-l2-groups",
    indexGroupKey: "items-forces",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: group.l2_index_prompt_hash,
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "灵剑",
      fact_type: "item",
      fact: "云筝得到灵剑。",
      evidence: ["灵剑"],
      importance: 0.8,
      confidence: 0.9
    }]
  });

  const baseFacts = await db.listL2Facts({ bookId: "book-l2-groups", indexGroupKeys: ["base"], startChapter: 1, endChapter: 1 });
  const specializedFacts = await db.listL2Facts({ bookId: "book-l2-groups", indexGroupKeys: ["items-forces"], startChapter: 1, endChapter: 1 });
  assert.equal(baseFacts.length, 1);
  assert.equal(baseFacts[0].index_group_key, "base");
  assert.equal(specializedFacts.length, 1);
  assert.equal(specializedFacts[0].entity, "灵剑");
  assert.equal(db.getL2Coverage({ bookId: "book-l2-groups", indexGroupKey: "base", startChapter: 1, endChapter: 1 }).chapters.facts, 1);
  assert.equal(db.getL2Coverage({ bookId: "book-l2-groups", indexGroupKey: "items-forces", startChapter: 1, endChapter: 1 }).chapters.facts, 1);

  const promptGroup = db.createPromptGroup({
    book_id: "book-l2-groups",
    name: "法宝分析",
    summary_prompt: "分析灵剑和宗门",
    index_group_keys: ["items-forces"]
  });
  assert.deepEqual(promptGroup.index_group_keys, ["items-forces"]);
  const autoPromptGroup = db.createPromptGroup({
    book_id: "book-l2-groups",
    name: "自动分析",
    summary_prompt: "分析任意目标"
  });
  assert.deepEqual(autoPromptGroup.index_group_keys, []);

  assert.equal(db.disableBookIndexGroup("book-l2-groups", "items-forces").disabled, true);
  assert.equal(db.listBookIndexGroups("book-l2-groups").some((entry) => entry.group_key === "items-forces"), false);
});

test("L2 index coverage errors include the invalid index group key", () => {
  const bookId = "book-l2-coverage-disabled";
  db.ensureBook(bookId, "覆盖率错误");
  db.createBookIndexGroup(bookId, {
    group_key: "items-old",
    name: "旧道具索引",
    l2_index_prompt: "旧道具事实"
  });
  db.disableBookIndexGroup(bookId, "items-old");

  assert.throws(
    () => workflows.getL2IndexCoverageForBook({
      bookId,
      indexGroupKey: "items-old",
      startChapter: 1,
      endChapter: 20
    }),
    /索引组不存在或已禁用：items-old/
  );
});

test("builds L2 indexes, skips fresh facts, and keeps requests ZDR-shaped", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l2-task",
    chapterIndex: 1,
    title: "第一章",
    content: "陈平安得到木剑。"
  });

  const previousFetch = global.fetch;
  let responseCalls = 0;
  const capturedBodies = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    responseCalls += 1;
    const body = JSON.parse(request.body);
    capturedBodies.push(body);
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_${responseCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ facts: [{
          category: "character",
          entity: "陈平安",
          aliases: [],
          tags: ["木剑"],
          related_entities: ["木剑"],
          fact_type: "item_gain",
          fact: "陈平安得到木剑。",
          evidence: ["木剑"],
          importance: 0.8,
          confidence: 0.9
        }] }) }] }]
      })
    };
  };

  try {
    const task = workflows.startL2IndexTask({
      book_id: "book-l2-task",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(task);
    assert.equal(task.status, "completed");
    assert.deepEqual(task.result.diagnostics, {
      generated_facts: 1,
      admitted_facts: 1,
      rejected_facts: 0,
      candidate_facts: 0,
      candidate_filtered_facts: 0,
      missing_scope_fields: 0,
      historical_rescan_facts: 0,
      historical_rescan_chapters: 0
    });
    assert.equal(responseCalls, 1);
    assert.equal(capturedBodies[0].store, false);
    assert.equal(Object.hasOwn(capturedBodies[0], "background"), false);
    assert.equal(capturedBodies[0].text.format.name, "l2_chapter_facts");

    const skipped = workflows.startL2IndexTask({
      book_id: "book-l2-task",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(skipped);
    assert.equal(skipped.progress.skipped, 1, JSON.stringify({ error: skipped.error, events: skipped.events.slice(-3) }));
    assert.equal(responseCalls, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("routes L1/L2 single-chapter indexing through Dify provider and stores workflow signatures", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-dify-index-provider",
    chapterIndex: 1,
    title: "第一章",
    content: "陈平安得到飞剑。"
  });

  const previousFetch = global.fetch;
  const previousL1Provider = appConfig.config.indexing.l1Provider;
  const previousL2Provider = appConfig.config.indexing.l2Provider;
  const previousL1Version = appConfig.config.dify.l1WorkflowVersion;
  const previousL2Version = appConfig.config.dify.l2WorkflowVersion;
  let openaiCalls = 0;
  let l1WorkflowCalls = 0;
  let l2WorkflowCalls = 0;
  const seenInputs = [];

  appConfig.config.indexing.l1Provider = "dify";
  appConfig.config.indexing.l2Provider = "dify";
  appConfig.config.dify.l1WorkflowVersion = "v7";
  appConfig.config.dify.l2WorkflowVersion = "v9";

  global.fetch = async (url, request = {}) => {
    if (String(url).includes("api.openai.com/v1/models") || String(url).includes("api.openai.com/v1/responses")) {
      openaiCalls += 1;
      throw new Error("Dify provider should not call OpenAI");
    }
    if (String(url).includes("/parameters")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ user_input_form: [] })
      };
    }
    if (!String(url).includes("/workflows/run")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    seenInputs.push(body.inputs || {});
    const isL2 = Object.hasOwn(body.inputs || {}, "index_group_key");
    if (isL2) {
      l2WorkflowCalls += 1;
      return {
        ok: true,
        json: async () => ({
          data: {
            outputs: {
              output: JSON.stringify({
                facts: [{
                  category: "item",
                  entity: "飞剑",
                  aliases: ["本命飞剑"],
                  tags: ["飞剑"],
                  related_entities: ["陈平安"],
                  fact_type: "item_gain",
                  fact: "陈平安得到飞剑。",
                  evidence: ["飞剑"],
                  importance: 0.8,
                  confidence: 0.9
                }]
              })
            }
          }
        })
      };
    }
    l1WorkflowCalls += 1;
    return {
      ok: true,
      json: async () => ({
        data: {
          outputs: {
            result: JSON.stringify({
              route_schema_version: "l1-route-v1",
              route_entities: [{ name: "陈平安", type: "character", aliases: [], role: "主角", note: "得到飞剑" }],
              route_keywords: ["陈平安", "飞剑"],
              signals: [{ category: "item", strength: 0.8, entities: ["飞剑"], keywords: ["飞剑"], reason: "物件获得" }],
              category_scores: {
                character: 0.6,
                relationship: 0,
                cultivation: 0,
                force: 0,
                item: 0.8,
                location: 0,
                event: 0.4,
                foreshadowing: 0,
                other: 0
              }
            })
          }
        }
      })
    };
  };

  try {
    const l1Task = workflows.startL1IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l1Task);
    assert.equal(l1Task.status, "completed");
    assert.equal(l1WorkflowCalls, 1);
    assert.equal(db.getL1ChapterIndex("book-dify-index-provider", 1).model, "dify:l1:v7");

    const l2Task = workflows.startL2IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l2Task);
    assert.equal(l2Task.status, "completed");
    assert.equal(l2WorkflowCalls, 1);
    assert.equal(db.getL2ChapterStatus("book-dify-index-provider", 1).model, "dify:l2:v9");
    assert.equal(openaiCalls, 0);
    assert.equal(seenInputs.some((input) => typeof input.l1_route_json === "string"), true);

    const l1Skipped = workflows.startL1IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l1Skipped);
    assert.equal(l1Skipped.progress.skipped, 1);
    assert.equal(l1WorkflowCalls, 1);

    appConfig.config.dify.l1WorkflowVersion = "v8";
    const l1Rebuilt = workflows.startL1IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l1Rebuilt);
    assert.equal(l1Rebuilt.progress.completed, 1);
    assert.equal(l1WorkflowCalls, 2);
    assert.equal(db.getL1ChapterIndex("book-dify-index-provider", 1).model, "dify:l1:v8");

    const l2Skipped = workflows.startL2IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l2Skipped);
    assert.equal(l2Skipped.progress.skipped, 1);
    assert.equal(l2WorkflowCalls, 1);

    appConfig.config.dify.l2WorkflowVersion = "v10";
    const l2Rebuilt = workflows.startL2IndexTask({
      book_id: "book-dify-index-provider",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l2Rebuilt);
    assert.equal(l2Rebuilt.progress.completed, 1);
    assert.equal(l2WorkflowCalls, 2);
    assert.equal(db.getL2ChapterStatus("book-dify-index-provider", 1).model, "dify:l2:v10");
  } finally {
    global.fetch = previousFetch;
    appConfig.config.indexing.l1Provider = previousL1Provider;
    appConfig.config.indexing.l2Provider = previousL2Provider;
    appConfig.config.dify.l1WorkflowVersion = previousL1Version;
    appConfig.config.dify.l2WorkflowVersion = previousL2Version;
  }
});

test("builds analysis execution signatures from provider and workflow versions", () => {
  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousChapterVersion = appConfig.config.dify.analysisChapterWorkflowVersion;
  const previousSummaryVersion = appConfig.config.dify.analysisSummaryWorkflowVersion;
  try {
    appConfig.config.indexing.analysisProvider = "dify";
    appConfig.config.dify.analysisChapterWorkflowVersion = "v12";
    appConfig.config.dify.analysisSummaryWorkflowVersion = "v13";
    assert.equal(workflows.analysisChapterExecutionSignature("gpt-test"), "dify:analysis:chapter:v12");
    assert.equal(workflows.analysisSummaryExecutionSignature("gpt-test"), "dify:analysis:summary:v13");

    appConfig.config.indexing.analysisProvider = "openai";
    assert.equal(workflows.analysisChapterExecutionSignature("gpt-x"), "gpt-x");
    assert.equal(workflows.analysisSummaryExecutionSignature("gpt-y"), "gpt-y");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    appConfig.config.dify.analysisChapterWorkflowVersion = previousChapterVersion;
    appConfig.config.dify.analysisSummaryWorkflowVersion = previousSummaryVersion;
  }
});

test("L2 targeted modes ignore force and do not rebuild the whole range", async () => {
  for (const chapterIndex of [1, 2, 3]) {
    await db.saveEncryptedChapter({
      bookId: "book-l2-targeted-mode",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }
  const completedChapter = db.getChapterMetadata("book-l2-targeted-mode", 1);
  const failedChapter = db.getChapterMetadata("book-l2-targeted-mode", 2);
  await db.saveL2ChapterFacts({
    bookId: "book-l2-targeted-mode",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: completedChapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "event",
      entity: "第一章",
      fact_type: "existing",
      fact: "第一章已有索引。",
      evidence: ["第一章"],
      importance: 0.8,
      confidence: 0.9
    }]
  });
  db.saveL2ChapterStatus({
    bookId: "book-l2-targeted-mode",
    chapterIndex: 2,
    status: "failed",
    sourceHmac: failedChapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    errorSummary: "previous failure"
  });

  const previousFetch = global.fetch;
  let responseCalls = 0;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    responseCalls += 1;
    const body = JSON.parse(request.body);
    const input = JSON.stringify(body.input);
    const chapterMatch = input.match(/章节\s*(\d+)/);
    const chapterIndex = Number(chapterMatch?.[1] || responseCalls);
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_targeted_${responseCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ facts: [{
          category: "event",
          entity: `第${chapterIndex}章`,
          aliases: [],
          tags: [],
          related_entities: [],
          fact_type: "rebuilt",
          fact: `第${chapterIndex}章被处理。`,
          evidence: [`第${chapterIndex}章`],
          importance: 0.8,
          confidence: 0.9
        }] }) }] }]
      })
    };
  };

  try {
    const retryTask = workflows.startL2IndexTask({
      book_id: "book-l2-targeted-mode",
      start_chapter: 1,
      end_chapter: 3,
      force: true,
      mode: "retry_failed"
    });
    await waitForTask(retryTask);
    assert.equal(retryTask.progress.completed, 1);
    assert.equal(retryTask.progress.skipped, 2);
    assert.equal(responseCalls, 1);
    assert.equal(db.getL2ChapterStatus("book-l2-targeted-mode", 2).status, "completed");
    assert.equal(db.getL2ChapterStatus("book-l2-targeted-mode", 3), null);

    const missingTask = workflows.startL2IndexTask({
      book_id: "book-l2-targeted-mode",
      start_chapter: 1,
      end_chapter: 3,
      force: true,
      mode: "missing"
    });
    await waitForTask(missingTask);
    assert.equal(missingTask.progress.completed, 1);
    assert.equal(missingTask.progress.skipped, 2);
    assert.equal(responseCalls, 2);
    assert.equal(db.getL2ChapterStatus("book-l2-targeted-mode", 3).status, "completed");
  } finally {
    global.fetch = previousFetch;
  }
});

test("book index prompts are saved, used by L1/L2 tasks, and change freshness hash", async () => {
  const customL1 = "自定义 L1 Prompt：只提炼人物与事件。";
  const customL2 = "自定义 L2 Prompt：只提炼可检索事实。";
  await db.saveEncryptedChapter({
    bookId: "book-index-prompt",
    chapterIndex: 1,
    title: "第一章",
    content: "陈平安得到木剑。"
  });

  const saved = db.updateBookIndexPrompts("book-index-prompt", {
    l1_index_prompt: customL1,
    l2_index_prompt: customL2
  });
  assert.equal(saved.l1_index_prompt, customL1);
  assert.equal(saved.l2_index_prompt, customL2);
  assert.notEqual(saved.l1_index_prompt_hash, "l1-route-v1");
  assert.notEqual(saved.l2_index_prompt_hash, "l2-v1-typed-facts");

  const previousFetch = global.fetch;
  const capturedBodies = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    capturedBodies.push(body);
    const formatName = body.text?.format?.name;
    const outputValue = formatName === "l1_chapter_index"
      ? {
        route_schema_version: "l1-route-v1",
        route_entities: [{ name: "陈平安", type: "character", aliases: [], role: "持有者", note: "得到木剑" }],
        route_keywords: ["陈平安", "木剑"],
        signals: [{ category: "item", strength: 0.8, entities: ["陈平安", "木剑"], keywords: ["木剑"], reason: "物品获得信号" }],
        category_scores: {
          character: 0.5,
          relationship: 0,
          cultivation: 0,
          force: 0,
          item: 0.8,
          location: 0,
          event: 0.4,
          foreshadowing: 0,
          other: 0
        }
      }
      : {
        facts: [{
          category: "item",
          entity: "木剑",
          aliases: [],
          tags: [],
          related_entities: ["陈平安"],
          fact_type: "item_gain",
          fact: "陈平安得到木剑。",
          evidence: ["木剑"],
          importance: 0.8,
          confidence: 0.9
        }]
      };
    return {
      ok: true,
      json: async () => ({
        id: `resp_index_prompt_${capturedBodies.length}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify(outputValue) }] }]
      })
    };
  };

  try {
    const l1Task = workflows.startL1IndexTask({
      book_id: "book-index-prompt",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l1Task);
    assert.equal(l1Task.status, "completed");
    assert.equal(db.getL1ChapterIndex("book-index-prompt", 1).prompt_hash, saved.l1_index_prompt_hash);
    assert.equal(JSON.stringify(capturedBodies[0].input).includes(customL1), true);

    const l2Task = workflows.startL2IndexTask({
      book_id: "book-index-prompt",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(l2Task);
    assert.equal(l2Task.status, "completed");
    assert.equal(db.getL2ChapterStatus("book-index-prompt", 1).prompt_hash, saved.l2_index_prompt_hash);
    assert.equal(JSON.stringify(capturedBodies[1].input).includes(customL2), true);
    const l2InputText = capturedBodies[1].input[0].content[0].text;
    assert.equal(l2InputText.includes("route_entities"), true);
    assert.equal(l2InputText.includes("key_events"), false);

    const skippedL2 = workflows.startL2IndexTask({
      book_id: "book-index-prompt",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(skippedL2);
    assert.equal(skippedL2.progress.skipped, 1);
    assert.equal(capturedBodies.length, 2);
  } finally {
    global.fetch = previousFetch;
  }
});

test("creates, edits, lists, and deletes prompt groups with categories", () => {
  db.ensureBook("prompt-book", "测试书籍");
  db.ensureBook("other-prompt-book", "另一书籍");
  const created = db.createPromptGroup({
    book_id: "prompt-book",
    name: "角色定位 Prompt",
    category: "测试书籍",
    chapter_prompt: "逐章提取角色身份",
    summary_prompt: "汇总角色身份"
  });

  assert.equal(created.name, "角色定位 Prompt");
  assert.equal(created.book_id, "prompt-book");
  assert.equal(created.category, "测试书籍");
  assert.equal(db.listPromptGroups({ bookId: "prompt-book" }).some((group) => group.id === created.id), true);
  assert.equal(db.listPromptGroups({ bookId: "other-prompt-book" }).some((group) => group.id === created.id), false);

  const updated = db.updatePromptGroup(created.id, {
    name: "角色定位 Prompt v2",
    book_id: "prompt-book",
    category: "测试书籍",
    summary_prompt: "重新汇总角色身份"
  });
  assert.equal(updated.name, "角色定位 Prompt v2");
  assert.equal(updated.book_id, "prompt-book");
  assert.equal(updated.category, "测试书籍");
  assert.equal(updated.chapter_prompt, "逐章提取角色身份");
  assert.equal(updated.summary_prompt, "重新汇总角色身份");

  assert.equal(db.deletePromptGroup(created.id).deleted, true);
  assert.equal(db.getPromptGroup(created.id), null);
});

test("analysis prompt groups can save summary prompt without chapter prompt", () => {
  db.ensureBook("analysis-prompt-book", "分析书籍");
  const created = db.createPromptGroup({
    book_id: "analysis-prompt-book",
    name: "势力关系分析",
    category: "分析书籍",
    summary_prompt: "只分析宗门势力关系"
  });

  assert.equal(created.name, "势力关系分析");
  assert.equal(created.book_id, "analysis-prompt-book");
  assert.equal(created.summary_prompt, "只分析宗门势力关系");
  assert.equal(created.chapter_prompt, "");

  const updated = db.updatePromptGroup(created.id, {
    summary_prompt: "改为分析人物关系"
  });
  assert.equal(updated.summary_prompt, "改为分析人物关系");
  assert.equal(updated.chapter_prompt, "");

  assert.equal(db.deletePromptGroup(created.id).deleted, true);
});

test("imports once, skips stored chapters, and analyzes from encrypted local store", async () => {
  const previousFetch = global.fetch;
  let difyCalls = 0;
  let openaiCalls = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("/parameters")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ user_input_form: [] })
      };
    }

    if (String(url).includes("/workflows/run")) {
      difyCalls += 1;
      const body = JSON.parse(request.body);
      const chapters = [];
      for (let index = body.inputs.start_chapter; index <= body.inputs.end_chapter; index += 1) {
        chapters.push({
          chapter_index: index,
          chapter_title: `第${index}章`,
          content: `测试章节 ${index} 的原文`
        });
      }
      return {
        ok: true,
        json: async () => ({ data: { outputs: { result: JSON.stringify({ chapters }) } } })
      };
    }

    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (String(url).includes("api.openai.com/v1/responses")) {
      openaiCalls += 1;
      const body = JSON.parse(request.body);
      const formatName = body.text?.format?.name || "";
      const text = body.input[0].content[0].text;
      const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
      const outputValue = formatName === "final_analysis"
        ? { title: "汇总", summary: "全书摘要", items: [], failed_chapters: [] }
        : { chapter_index: chapterIndex, chapter_title: `第${chapterIndex}章`, summary: "章节摘要", key_points: [], evidence_notes: [] };
      if (formatName !== "final_analysis") {
        assert.equal(formatName, "chapter_result");
      }
      return {
        ok: true,
        json: async () => ({
          id: `resp_${openaiCalls}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify(outputValue) }] }]
        })
      };
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    const firstImport = workflows.startImportTask({
      book_id: "book-e2e",
      start_chapter: 1,
      end_chapter: 3
    });
    await waitForTask(firstImport);
    assert.equal(firstImport.status, "completed");
    assert.equal(difyCalls, 1);
    assert.equal(db.listChapterMetadata("book-e2e").length, 3);

    const secondImport = workflows.startImportTask({
      book_id: "book-e2e",
      start_chapter: 1,
      end_chapter: 3
    });
    await waitForTask(secondImport);
    assert.equal(secondImport.progress.skipped, 3);
    assert.equal(difyCalls, 1);

    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      book_id: "book-e2e",
      start_chapter: 1,
      end_chapter: 3
    });
    await waitForTask(analysis);
    assert.equal(analysis.status, "completed");
    assert.equal(openaiCalls, 4);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "全书摘要");
  } finally {
    global.fetch = previousFetch;
  }
});

test("import preflights Dify token before running chapter batches", async () => {
  const previousFetch = global.fetch;
  let workflowCalls = 0;

  global.fetch = async (url) => {
    if (String(url).includes("/parameters")) {
      return {
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ code: "unauthorized", message: "Access token is invalid" })
      };
    }
    if (String(url).includes("/workflows/run")) {
      workflowCalls += 1;
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    const task = workflows.startImportTask({
      book_id: "book-dify-token",
      start_chapter: 1,
      end_chapter: 3
    });
    await waitForTerminalTask(task);
    assert.equal(task.status, "failed");
    assert.equal(workflowCalls, 0);
    assert.match(task.error, /Dify .*鉴权失败/);
    assert.match(task.error, /DIFY_CHAPTER_WORKFLOW_API_KEY/);
  } finally {
    global.fetch = previousFetch;
  }
});

test("tests Dify connection with target-specific API keys", async () => {
  const previousFetch = global.fetch;
  const seenTokens = [];
  global.fetch = async (_url, request = {}) => {
    seenTokens.push(String(request.headers?.Authorization || ""));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ user_input_form: [] })
    };
  };

  try {
    await dify.testDifyConnection({ target: "import" });
    await dify.testDifyConnection({ target: "l1" });
    await dify.testDifyConnection({ target: "l2" });
    assert.equal(seenTokens.includes("Bearer app-test"), true);
    assert.equal(seenTokens.includes("Bearer app-l1-test"), true);
    assert.equal(seenTokens.includes("Bearer app-l2-test"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("retries transient Dify connection failures with a target label", async () => {
  const previousFetch = global.fetch;
  let attempts = 0;
  global.fetch = async () => {
    attempts += 1;
    if (attempts < 3) {
      throw new Error("fetch failed");
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ user_input_form: [] })
    };
  };

  try {
    const result = await dify.testDifyConnection({ target: "analysis_summary" });
    assert.equal(result.ok, true);
    assert.equal(attempts, 3);
  } finally {
    global.fetch = previousFetch;
  }
});

test("labels Dify connection failures after short retry exhaustion", async () => {
  const previousFetch = global.fetch;
  let attempts = 0;
  global.fetch = async () => {
    attempts += 1;
    throw new Error("fetch failed");
  };

  try {
    await assert.rejects(
      () => dify.testDifyConnection({ target: "analysis_chapter" }),
      /无法连接 Dify API：analysis_chapter parameters @ .*fetch failed.*已重试 3\/3/
    );
    assert.equal(attempts, 3);
  } finally {
    global.fetch = previousFetch;
  }
});

test("retries transient Dify workflow failures with a target label", async () => {
  const previousFetch = global.fetch;
  let attempts = 0;
  global.fetch = async () => {
    attempts += 1;
    if (attempts < 2) {
      throw new Error("fetch failed");
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: { outputs: { result: "ok" } } })
    };
  };

  try {
    const outputs = await dify.runDifyWorkflow({
      apiKey: "app-analysis-summary-test",
      inputs: {},
      target: "analysis_summary"
    });
    assert.deepEqual(outputs, { result: "ok" });
    assert.equal(attempts, 2);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analyzes selected non-contiguous chapters, preserves prompt snapshot, and deletes run", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-selected",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });
  await db.saveEncryptedChapter({
    bookId: "book-selected",
    chapterIndex: 2,
    title: "第二章",
    content: "第二章正文"
  });
  await db.saveEncryptedChapter({
    bookId: "book-selected",
    chapterIndex: 3,
    title: "第三章",
    content: "第三章正文"
  });

  const previousFetch = global.fetch;
  const requestedChapters = [];

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    const text = body.input[0].content[0].text;
    if (formatName === "final_analysis" || (!formatName && !text.includes("章节编号："))) {
      return {
        ok: true,
        json: async () => ({
          id: "resp_summary",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "汇总", summary: "选择章节", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    requestedChapters.push(chapterIndex);
    return {
      ok: true,
      json: async () => ({
        id: `resp_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: "章节摘要",
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const prompt = db.normalizePromptSettings({
      name: "快照模板",
      chapter_prompt: "SNAPSHOT_A",
      summary_prompt: "SUMMARY_A",
      schema_mode: "fields",
      schema_fields: [{ name: "name", label: "名称", type: "string", required: true, description: "" }]
    });
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "非连续选择",
      book_id: "book-selected",
      start_chapter: 1,
      end_chapter: 3,
      chapter_indexes: [3, 1, 1],
      prompt
    });
    await waitForTask(analysis);

    assert.deepEqual(requestedChapters, [1, 3]);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.name, "非连续选择");
    assert.deepEqual(result.chapter_indexes, [1, 3]);
    assert.equal(result.prompt.chapter_prompt, "SNAPSHOT_A");

    db.savePromptSettings({ chapter_prompt: "CHANGED_PROMPT" });
    const snapshotAfterDefaultChange = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(snapshotAfterDefaultChange.prompt.chapter_prompt, "SNAPSHOT_A");

    assert.equal(db.deleteAnalysisRun(analysis.id).deleted, true);
    assert.equal(db.getAnalysisRun(analysis.id), undefined);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis keeps default input without L1 and appends L1 context only when enabled", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-l1-analysis",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });
  const chapter = db.getChapterMetadata("book-l1-analysis", 1);
  db.saveL1ChapterIndex({
    bookId: "book-l1-analysis",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "L1 章节摘要",
      keywords: ["L1关键词"],
      entities: ["L1角色"],
      key_events: ["L1事件"],
      items_places_orgs: ["L1地点"],
      open_questions: ["L1伏笔"],
      confidence: 0.9
    }
  });
  db.saveL1WindowIndex({
    bookId: "book-l1-analysis",
    windowStart: 1,
    windowEnd: 10,
    status: "completed",
    sourceHmac: `1:${chapter.content_hmac}`,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "L1 窗口摘要",
      timeline: ["L1时间线"],
      entity_changes: [],
      relationship_changes: [],
      foreshadowing: ["L1伏笔线索"],
      covered_chapters: [1],
      missing_chapters: [],
      confidence: 0.8
    }
  });

  const previousFetch = global.fetch;
  const chapterPrompts = [];
  const summaryPrompts = [];

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "final_analysis") {
      summaryPrompts.push(text);
      return {
        ok: true,
        json: async () => ({
          id: "resp_summary_l1",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "汇总", summary: "汇总摘要", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    assert.equal(formatName, "chapter_result");
    chapterPrompts.push(text);
    return {
      ok: true,
      json: async () => ({
        id: "resp_chapter_l1",
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: 1,
              chapter_title: "第一章",
              summary: "章节摘要",
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const withoutL1 = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      book_id: "book-l1-analysis",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(withoutL1);
    assert.equal(chapterPrompts[0].includes("可选 L1 章节上下文 JSON"), false);
    assert.equal(summaryPrompts[0].includes("可选 L1 窗口上下文 JSON"), false);

    const withL1 = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      book_id: "book-l1-analysis",
      start_chapter: 1,
      end_chapter: 1,
      use_l1_context: true
    });
    await waitForTask(withL1);
    assert.equal(chapterPrompts[1].includes("可选 L1 章节上下文 JSON"), true);
    assert.equal(chapterPrompts[1].includes("L1 章节摘要"), true);
    assert.equal(summaryPrompts[1].includes("可选 L1 窗口上下文 JSON"), false);
    assert.equal(summaryPrompts[1].includes("L1 窗口摘要"), false);
    const result = await workflows.publicAnalysisRunWithResult(withL1.id);
    assert.equal(result.prompt.use_l1_context, true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("fast index analysis uses L2 facts without decrypting chapter text", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-fast-index",
    chapterIndex: 1,
    title: "第一章",
    content: "如果读取原文测试应失败"
  });
  const chapter = db.getChapterMetadata("book-fast-index", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-fast-index",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "陈平安",
      fact_type: "identity",
      fact: "陈平安是关键人物。",
      evidence: ["关键人物"],
      importance: 0.8,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  let summaryCalls = 0;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    assert.equal(text.includes("章节原文："), false);
    assert.equal(text.includes("如果读取原文测试应失败"), false);
    summaryCalls += 1;
    return {
      ok: true,
      json: async () => ({
        id: "resp_fast_index",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "索引汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      book_id: "book-fast-index",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(analysis);
    assert.equal(summaryCalls, 1);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "完成");
    assert.equal(result.finalResult.source_stats, undefined);
    assert.equal(result.source_stats.source_review_chapters, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis runs without a prompt group and recalls fact body keywords", async () => {
  const bookId = "book-l2-query";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (const [chapterIndex, fact] of [
    [156, "剑胚外形为拳头大小、银块模样的东西，悬浮在空中。"],
    [162, "老秀才赠予陈平安一块名为“小酆都”的剑胚，外形似银锭，品秩很高。"],
    [191, "这口飞剑不再是一颗银锭的粗俗模样，极其纤小，晶莹剔透。"],
    [221, "飞剑初一如一条小小的白虹，剑身纤细，锋芒毕露。"]
  ]) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: "",
        fact_type: "appearance",
        fact,
        evidence: [fact.slice(0, 20)],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let summaryCalls = 0;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    assert.equal(text.includes("章节原文："), false);
    assert.equal(text.includes("第156章原文不应被读取"), false);
    assert.equal(body.text?.format?.name || "", "");
    summaryCalls += 1;
    summaryInput = text;
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_summary",
        output: [{ content: [{ type: "output_text", text: "## 初一外形演化时间线\n第156章为银块模样，第162章似银锭，第191章脱离银锭，第221章如白虹。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 300,
      index_group_keys: ["sword-special"],
      query: "帮我查找剑来飞剑专项 L2 中关于初一（早期外形是银锭，原文中称之为小银锭）的内容，并整理成初一外形演化时间线"
    });
    await waitForTask(analysis);
    assert.equal(summaryCalls, 1);
    assert.equal(summaryInput.includes("小酆都"), true);
    assert.equal(summaryInput.includes("外形似银锭"), true);
    assert.equal(summaryInput.includes("小小的白虹"), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(typeof result.finalResult, "string");
    assert.equal(result.finalResult.includes("初一外形演化时间线"), true);
    assert.equal(result.source_stats.analysis_mode, "l2_query");
    assert.equal(result.source_stats.recalled_facts, 4);
    assert.equal(result.source_stats.source_review_chapters, 0);
    assert.equal(result.source_stats.l2_query_material_mode, "direct");
    assert.equal(result.source_stats.l2_query_chunk_count, 1);
    assert.deepEqual(result.source_stats.index_group_keys, ["sword-special"]);
    assert.equal(result.prompt.l2_query.includes("小银锭"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis strips appearance suffix from target subject", async () => {
  const bookId = "book-l2-query-character-appearance";
  db.createBookIndexGroup(bookId, {
    group_key: "characters-relationships",
    name: "人物形象/关系",
    l2_index_prompt: "人物形象与人物关系事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 96,
    title: "第九十六章",
    content: "第96章原文不应被 L2 提问读取"
  });
  const chapter = db.getChapterMetadata(bookId, 96);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "characters-relationships",
    chapterIndex: 96,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-character-appearance",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "陆征",
      aliases: [],
      tags: ["形象"],
      related_entities: [],
      fact_type: "appearance_explicit",
      fact: "陆征被描述为中年，脸上有褶皱，整体形象油腻。",
      evidence: ["陆征被描述为中年，脸上有褶皱。"],
      importance: 0.8,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_character_appearance",
        output: [{ content: [{ type: "output_text", text: "## 陆征形象\n陆征呈现中年、油腻、有褶皱的形象。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 100,
      index_group_keys: ["characters-relationships"],
      query: "输出陆征的形象"
    });
    await waitForTask(analysis);
    assert.equal(summaryInput.includes("陆征被描述为中年"), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "陆征");
    assert.equal(result.source_stats.recalled_facts, 1);
    assert.equal(result.source_stats.target_candidate_facts, 1);
    assert.equal(result.finalResult.includes("陆征形象"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis completes with a local Markdown result when no facts match", async () => {
  const bookId = "book-l2-query-empty";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 1,
    title: "第一章",
    content: "第一章原文不应被读取"
  });
  const chapter = db.getChapterMetadata(bookId, 1);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "sword-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "location",
      entity: "小镇",
      fact_type: "location",
      fact: "小镇是故事早期地点。",
      evidence: ["小镇"],
      importance: 0.4,
      confidence: 0.8
    }]
  });

  const previousFetch = global.fetch;
  let responseCalls = 0;
  global.fetch = async (url) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    responseCalls += 1;
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1,
      index_group_keys: ["sword-special"],
      query: "查询初一小银锭外形演化时间线"
    });
    await waitForTask(analysis);
    assert.equal(responseCalls, 0);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.includes("未召回相关 L2 事实"), true);
    assert.equal(result.source_stats.analysis_mode, "l2_query");
    assert.equal(result.source_stats.candidate_facts, 1);
    assert.equal(result.source_stats.recalled_facts, 0);
    assert.equal(result.source_stats.l2_query_material_mode, "direct");
    assert.equal(result.source_stats.l2_query_chunk_count, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis splits large fact sets into budgeted summary batches", async () => {
  const bookId = "book-l2-query-large-budget";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  const anchors = new Map([
    [12, "剑胚早期像银锭，也被整理为小银锭阶段，仍与初一外形演化相关。"],
    [48, "老秀才赠予的小酆都剑胚与初一早期形态相关，事实正文明确出现小酆都。"],
    [96, "初一后来脱离银锭粗俗模样，剑身更纤细晶莹。"],
    [144, "飞剑初一如一条小小白虹，形成白虹阶段的外形线索。"]
  ]);
  for (let chapterIndex = 1; chapterIndex <= 180; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    const anchor = anchors.get(chapterIndex) || "初一外形演化事实：本章围绕初一、飞剑、剑胚、银锭、小银锭、白虹等称谓建立长事实素材。";
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: chapterIndex % 3 === 0 ? "初一" : "",
        aliases: ["小银锭", "剑胚"],
        tags: ["飞剑", "外形演化"],
        related_entities: ["陈平安"],
        fact_type: "appearance",
        fact: `${anchor} ${"补充上下文用于制造预算压力，但仍然只应作为 L2 fact 输入。".repeat(10)}`,
        evidence: [`第${chapterIndex}章证据摘录：${anchor}`],
        importance: anchors.has(chapterIndex) ? 0.98 : 0.72,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  const responseInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    assert.equal(text.includes("章节原文："), false);
    assert.equal(text.includes("原文不应被 L2 提问读取"), false);
    assert.ok(text.length <= 28000, `summary input exceeded budget: ${text.length}`);
    responseInputs.push(text);
    const isFinalMerge = text.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_query_${responseInputs.length}`,
        output: [{
          content: [{
            type: "output_text",
            text: isFinalMerge
              ? "## 初一外形演化时间线\n第12章：银锭/小银锭阶段。\n第48章：小酆都剑胚线索。\n第96章：脱离银锭粗俗模样。\n第144章：如小小白虹。"
              : "## 局部事实\n本批次保留初一、银锭、小酆都、剑胚、白虹等 L2 事实线索。"
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 180,
      index_group_keys: ["sword-special"],
      query: "查询初一外形演化时间线，重点关注银锭、小酆都、剑胚、白虹"
    });
    await waitForTask(analysis);
    assert.ok(responseInputs.length > 1, "large L2 query should call summary in batches plus final merge");
    assert.equal(responseInputs.some((text) => text.includes("L2 facts JSON：")), true);
    assert.equal(responseInputs.some((text) => text.includes("局部回答 Markdown")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(typeof result.finalResult, "string");
    assert.equal(result.finalResult.includes("初一外形演化时间线"), true);
    assert.equal(result.finalResult.includes("小酆都"), true);
    assert.equal(result.source_stats.analysis_mode, "l2_query");
    assert.equal(result.source_stats.l2_query_material_mode, "chunked");
    assert.ok(result.source_stats.l2_query_chunk_count > 1);
    assert.ok(result.source_stats.l2_query_recalled_facts_before_budget >= result.source_stats.l2_query_recalled_facts_after_budget);
    assert.equal(typeof result.source_stats.l2_query_omitted_by_budget, "number");
    assert.equal(typeof result.source_stats.l2_query_trimmed_by_budget, "boolean");
    const batchParts = result.summaryParts.filter((part) => part.part_key.startsWith("l2_query.batch."));
    assert.ok(batchParts.length > 1);
    assert.equal(result.summaryParts.some((part) => part.part_key === "l2_query.final.merge"), true);
    const finalTrace = result.sourceTrace.find((trace) => trace.part_key === "l2_query.final.merge");
    assert.equal(finalTrace.field_material_mode, "l2_query_chunk_merge");
    assert.equal(finalTrace.total_batches, batchParts.length);
    for (const part of result.summaryParts) {
      const match = /输入 (\d+) 字/.exec(part.input_summary);
      assert.ok(match, `missing input length for ${part.part_key}`);
      assert.ok(Number(match[1]) <= 28000, `${part.part_key} exceeded budget`);
    }
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis scans later chapter windows instead of stopping at the first candidate limit", async () => {
  const bookId = "book-l2-query-late-window";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 2200; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: chapterIndex >= 2100 ? "初一" : "无关高权重事实",
        aliases: chapterIndex >= 2100 ? ["晚期白虹"] : [],
        tags: chapterIndex >= 2100 ? ["飞剑", "后期"] : ["无关"],
        related_entities: [],
        fact_type: chapterIndex >= 2100 ? "appearance" : "background",
        fact: chapterIndex >= 2100
          ? `第${chapterIndex}章后期初一事实：初一在后段仍有晚期白虹形态线索。`
          : `第${chapterIndex}章无关高权重事实：只用于填满前置候选，不应回答初一后期问题。`,
        evidence: [`第${chapterIndex}章证据`],
        importance: chapterIndex >= 2100 ? 0.2 : 1,
        confidence: chapterIndex >= 2100 ? 0.6 : 1
      }]
    });
  }

  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_late_window",
        output: [{ content: [{ type: "output_text", text: "## 初一后期线索\n第2100章以后出现晚期白虹形态线索。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 2200,
      index_group_keys: ["sword-special"],
      query: "查询初一后期晚期白虹形态线索"
    });
    await waitForTask(analysis);
    assert.equal(summaryInputs.some((input) => input.includes("第2100章后期初一事实")), true);
    assert.equal(summaryInputs.some((input) => input.includes("晚期白虹形态线索")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.analysis_mode, "l2_query");
    assert.ok(result.source_stats.candidate_facts > 2000);
    assert.ok(result.source_stats.l2_query_candidate_windows > 1);
    assert.ok(result.source_stats.recalled_chapter_indexes.some((chapterIndex) => chapterIndex >= 2100));
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis preserves target-subject facts before broad related facts", async () => {
  const bookId = "book-l2-query-target-first";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  const targetChapters = [20, 80, 160, 240, 1227];
  const broadChapters = Array.from({ length: 180 }, (_, index) => index + 300);
  for (const chapterIndex of [...targetChapters, ...broadChapters]) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    const isTarget = targetChapters.includes(chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: "",
        aliases: isTarget ? ["小酆都"] : ["十五"],
        tags: isTarget ? ["初一"] : ["飞剑", "十五", "养剑葫", "陈平安", "战绩"],
        related_entities: isTarget ? ["陈平安"] : ["飞剑十五", "养剑葫"],
        fact_type: isTarget ? "ability" : "combat_record",
        fact: isTarget
          ? `第${chapterIndex}章目标事实：本章明确提到初一；${chapterIndex === 1227 ? "夜游剑和浮萍各有一部分剑意自行去了本命飞剑初一当中。" : "这是初一主体事实。"}`
          : `第${chapterIndex}章泛相关事实：陈平安、飞剑、十五、养剑葫、战绩、combat_record 等宽泛词高度命中，但不是目标主体事实。`,
        evidence: [`第${chapterIndex}章证据`],
        importance: isTarget ? 0.2 : 1,
        confidence: isTarget ? 0.6 : 1
      }]
    });
  }

  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_target_first",
        output: [{ content: [{ type: "output_text", text: "## 初一事实\n第1227章：夜游剑和浮萍剑意进入初一。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1300,
      index_group_keys: ["sword-special"],
      query: "查询初一相关事实，以及对应的章节"
    });
    await waitForTask(analysis);
    assert.equal(summaryInputs.some((input) => input.includes("第1227章目标事实")), true);
    assert.equal(summaryInputs.some((input) => input.includes("夜游剑和浮萍各有一部分剑意")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "初一");
    assert.equal(result.source_stats.target_recalled_facts, 5);
    assert.equal(result.source_stats.target_candidate_facts, 5);
    assert.equal(result.source_stats.l2_query_dropped_after_recall_limit > 0, true);
    assert.ok(result.source_stats.recalled_chapter_indexes.includes(1227));
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query analysis covers all target-subject facts across budgeted chunks", async () => {
  const bookId = "book-l2-query-target-full-coverage";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 220; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: "",
        aliases: ["小酆都"],
        tags: ["初一", "飞剑"],
        related_entities: ["陈平安"],
        fact_type: "ability",
        fact: `第${chapterIndex}章目标事实：初一专项事实 ${chapterIndex}，用于验证目标主体 facts 不被 160 上限截断。${"补充材料。".repeat(8)}`,
        evidence: [`第${chapterIndex}章证据`],
        importance: 0.5,
        confidence: 0.8
      }]
    });
  }

  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    assert.ok(summaryInput.length <= 28000, `summary input exceeded budget: ${summaryInput.length}`);
    const isFinalMerge = summaryInput.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_query_target_full_${summaryInputs.length}`,
        output: [{ content: [{ type: "output_text", text: isFinalMerge ? "## 初一事实全集\n覆盖 220 条目标事实。" : "## 局部初一事实\n本批次保留目标主体事实。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 220,
      index_group_keys: ["sword-special"],
      query: "查询初一相关事实，以及对应的章节"
    });
    await waitForTask(analysis);
    assert.equal(summaryInputs.some((input) => input.includes("第220章目标事实")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "初一");
    assert.equal(result.source_stats.target_candidate_facts, 220);
    assert.equal(result.source_stats.target_selected_facts, 220);
    assert.equal(result.source_stats.target_recalled_facts, 220);
    assert.equal(result.source_stats.recalled_facts, 220);
    assert.equal(result.source_stats.l2_query_dropped_after_recall_limit, 0);
    assert.ok(result.source_stats.l2_query_chunk_count > 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query possessive target narrows recall to owner plus object facts", async () => {
  const bookId = "book-l2-query-possessive-target";
  db.createBookIndexGroup(bookId, {
    group_key: "item-special",
    name: "物件专项",
    l2_index_prompt: "物件专项事实"
  });
  const rows = [
    {
      chapterIndex: 23,
      entity: "祖荫槐叶",
      related_entities: ["陈平安", "老槐树"],
      fact_type: "origin",
      fact: "祖荫槐叶来自老槐树，最终落入陈平安手中。",
      evidence: ["老槐树 / 陈平安 / 槐叶"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 259,
      entity: "老龙袍",
      related_entities: ["苻南华"],
      fact_type: "classification",
      fact: "老龙袍是一件半仙兵法袍。",
      evidence: ["老龙袍 / 法袍"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 286,
      entity: "金醴",
      aliases: ["法袍金醴"],
      tags: ["道具", "护甲", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "origin",
      fact: "金醴是一件品秩极高的法袍，陈平安请人对其施展障眼法。",
      evidence: ["陈平安 / 法袍金醴"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 295,
      entity: "金醴",
      aliases: ["法袍金醴", "法袍"],
      tags: ["道具", "护甲", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "restriction",
      fact: "陈平安动用法袍金醴的法相时会消耗大量真气。",
      evidence: ["陈平安 / 金醴 / 法相"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 928,
      entity: "陈平安的鲜红法袍",
      aliases: [],
      tags: ["道具", "护甲", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "appearance",
      fact: "陈平安变成身穿一袭鲜红法袍的模样，身躯如丝线交织。",
      evidence: ["陈平安 / 鲜红法袍"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 1096,
      entity: "鲜红法袍",
      aliases: ["仙蜕法袍"],
      tags: ["道具", "护甲", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "ownership",
      fact: "陈平安在与马苦玄对峙时穿上鲜红法袍，此袍好似仙蜕。",
      evidence: ["陈平安 / 鲜红法袍 / 仙蜕"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 1102,
      entity: "法袍（陈平安所穿）",
      aliases: ["鲜红法袍"],
      tags: ["道具", "护甲", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "appearance",
      fact: "陈平安换了一身鲜红颜色的法袍，在雪景中显得火红异常。",
      evidence: ["陈平安 / 法袍 / 鲜红颜色"],
      importance: 0.95,
      confidence: 0.95
    }
  ];

  for (const row of rows) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex: row.chapterIndex,
      title: `第${row.chapterIndex}章`,
      content: `第${row.chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, row.chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "item-special",
      chapterIndex: row.chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: row.entity,
        aliases: row.aliases || [],
        tags: row.tags || [],
        related_entities: row.related_entities,
        fact_type: row.fact_type,
        fact: row.fact,
        evidence: row.evidence,
        importance: row.importance,
        confidence: row.confidence
      }]
    });
  }

  const previousFetch = global.fetch;
  let recalledFacts = [];
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    recalledFacts = extractL2QueryFacts(summaryInput);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_possessive_target",
        output: [{ content: [{ type: "output_text", text: "## 法袍事实\n保留目标主体相关法袍事实。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1200,
      index_group_keys: ["item-special"],
      query: "帮我总结“陈平安的鲜红法袍”的信息，包含：首次出场时间和地点、防御力"
    });
    await waitForTask(analysis);
    assert.deepEqual(recalledFacts.map((fact) => fact.entity), ["陈平安的鲜红法袍", "鲜红法袍", "法袍（陈平安所穿）"]);
    assert.equal(summaryInput.includes("金醴"), false);
    assert.equal(summaryInput.includes("法袍金醴"), false);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "陈平安的鲜红法袍");
    assert.equal(result.source_stats.target_candidate_facts, 3);
    assert.equal(result.source_stats.target_selected_facts, 3);
    assert.equal(result.source_stats.target_recalled_facts, 3);
    assert.equal(result.source_stats.target_recalled_chapters, 3);
    assert.equal(result.source_stats.recalled_facts, 3);

    const genericAnalysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1200,
      index_group_keys: ["item-special"],
      query: "帮我总结“陈平安的法袍”的信息，包含：持有者"
    });
    await waitForTask(genericAnalysis);
    assert.deepEqual(recalledFacts.map((fact) => fact.entity).sort(), ["法袍（陈平安所穿）", "金醴", "金醴", "陈平安的鲜红法袍", "鲜红法袍"].sort());
    assert.equal(recalledFacts.some((fact) => fact.entity === "老龙袍"), false);
    const genericResult = await workflows.publicAnalysisRunWithResult(genericAnalysis.id);
    assert.equal(genericResult.source_stats.target_subject, "陈平安的法袍");
    assert.equal(genericResult.source_stats.target_candidate_facts, 5);
    assert.equal(genericResult.source_stats.target_selected_facts, 5);
    assert.equal(genericResult.source_stats.target_recalled_facts, 5);
    assert.equal(genericResult.source_stats.target_recalled_chapters, 5);
    assert.equal(genericResult.source_stats.recalled_facts, 5);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query slash aliases narrow single target recall instead of scanning all items", async () => {
  const bookId = "book-l2-query-slash-alias-target";
  db.createBookIndexGroup(bookId, {
    group_key: "item-special",
    name: "物件专项",
    l2_index_prompt: "物件专项事实"
  });
  const rows = [
    ...Array.from({ length: 80 }, (_, index) => ({
      chapterIndex: index + 1,
      entity: `无关物件${index + 1}`,
      aliases: [],
      tags: ["道具", "物件"],
      related_entities: ["陈平安"],
      fact_type: "ownership",
      fact: `无关物件${index + 1}与神人承露甲、甘露甲、西嶽没有直接关系。`,
      evidence: [`无关物件${index + 1}`],
      importance: 0.5,
      confidence: 0.8
    })),
    {
      chapterIndex: 250,
      entity: "神人承露甲",
      aliases: ["甘露甲", "甲丸"],
      tags: ["道具", "护甲", "兵家甲丸"],
      related_entities: ["楚濠"],
      fact_type: "classification",
      fact: "神人承露甲又称甘露甲，是一副兵家甲丸。",
      evidence: ["神人承露甲 / 甘露甲 / 兵家甲丸"],
      importance: 0.95,
      confidence: 0.95
    },
    {
      chapterIndex: 344,
      entity: "西嶽",
      aliases: ["甘露甲", "神人承露甲"],
      tags: ["道具", "护甲", "甲胄"],
      related_entities: ["钟魁", "陈平安"],
      fact_type: "ownership",
      fact: "西嶽是甘露甲、神人承露甲相关条目，曾与陈平安、钟魁相关。",
      evidence: ["西嶽 / 甘露甲 / 陈平安"],
      importance: 0.9,
      confidence: 0.95
    },
    {
      chapterIndex: 719,
      entity: "七彩甘露甲",
      aliases: ["甘露甲"],
      tags: ["道具", "护甲", "宝甲"],
      related_entities: ["赊月"],
      fact_type: "appearance",
      fact: "七彩甘露甲是甘露甲体系中的另一副宝甲。",
      evidence: ["七彩甘露甲 / 甘露甲"],
      importance: 0.75,
      confidence: 0.85
    }
  ];

  for (const row of rows) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex: row.chapterIndex,
      title: `第${row.chapterIndex}章`,
      content: `第${row.chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, row.chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "item-special",
      chapterIndex: row.chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: row.entity,
        aliases: row.aliases,
        tags: row.tags,
        related_entities: row.related_entities,
        fact_type: row.fact_type,
        fact: row.fact,
        evidence: row.evidence,
        importance: row.importance,
        confidence: row.confidence
      }]
    });
  }

  const previousFetch = global.fetch;
  let recalledFacts = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    recalledFacts = extractL2QueryFacts(summaryInput);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_slash_alias_target",
        output: [{ content: [{ type: "output_text", text: "## 神人承露甲\n只汇总目标甲胄事实。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 800,
      index_group_keys: ["item-special"],
      query: "帮我总结“神人承露甲/甘露甲/西嶽”的信息"
    });
    await waitForTask(analysis);
    assert.deepEqual(recalledFacts.map((fact) => fact.entity), ["神人承露甲", "西嶽", "七彩甘露甲"]);
    assert.equal(recalledFacts.some((fact) => fact.entity.startsWith("无关物件")), false);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "神人承露甲/甘露甲/西嶽");
    assert.equal(result.source_stats.target_candidate_facts, 3);
    assert.equal(result.source_stats.target_selected_facts, 3);
    assert.equal(result.source_stats.recalled_facts, 3);
    assert.equal(result.source_stats.l2_query_chunk_count, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query summaries use direct OpenAI when global analysis provider is Dify", async () => {
  const bookId = "book-l2-query-openai-summary-provider";
  db.createBookIndexGroup(bookId, {
    group_key: "item-special",
    name: "物件专项",
    l2_index_prompt: "物件专项事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 1,
    title: "第1章",
    content: "第1章原文不应被 L2 提问读取"
  });
  const chapter = db.getChapterMetadata(bookId, 1);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "item-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "陈平安的鲜红法袍",
      aliases: ["鲜红法袍"],
      tags: ["道具", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "ownership",
      fact: "陈平安持有并穿着鲜红法袍。",
      evidence: ["陈平安 / 鲜红法袍"],
      importance: 0.95,
      confidence: 0.95
    }]
  });

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousFetch = global.fetch;
  let openaiCalls = 0;
  let difyWorkflowCalls = 0;
  global.fetch = async (url, request) => {
    const href = String(url);
    if (href.includes("/parameters")) {
      return { ok: true, status: 200, json: async () => ({ user_input_form: [] }) };
    }
    if (href.includes("/workflows/run")) {
      difyWorkflowCalls += 1;
      return { ok: true, json: async () => ({ data: { outputs: { text: "" } } }) };
    }
    if (href.includes("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    openaiCalls += 1;
    const body = JSON.parse(request.body);
    assert.equal(body.input[0].content[0].text.includes("陈平安持有并穿着鲜红法袍"), true);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_openai_summary_provider",
        output: [{ content: [{ type: "output_text", text: "## 陈平安的鲜红法袍\n陈平安持有并穿着鲜红法袍。" }] }]
      })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1,
      index_group_keys: ["item-special"],
      query: "帮我总结“陈平安的鲜红法袍”的信息，包含：持有者"
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.finalResult.includes("陈平安的鲜红法袍"), true);
    assert.equal(openaiCalls > 0, true);
    assert.equal(difyWorkflowCalls, 0);
    assert.equal(result.source_stats.l2_query_summary_provider, "openai");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    global.fetch = previousFetch;
  }
});

test("L2 query falls back to local facts when OpenAI summary model is unavailable", async () => {
  const bookId = "book-l2-query-openai-model-unavailable-fallback";
  db.createBookIndexGroup(bookId, {
    group_key: "item-special",
    name: "物件专项",
    l2_index_prompt: "物件专项事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 1,
    title: "第1章",
    content: "第1章原文不应被 L2 提问读取"
  });
  const chapter = db.getChapterMetadata(bookId, 1);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "item-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "陈平安的鲜红法袍",
      aliases: ["鲜红法袍"],
      tags: ["道具", "法袍", "陈平安"],
      related_entities: ["陈平安"],
      fact_type: "ownership",
      fact: "陈平安持有并穿着鲜红法袍。",
      evidence: ["陈平安 / 鲜红法袍"],
      importance: 0.95,
      confidence: 0.95
    }]
  });

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousFetch = global.fetch;
  let responseCalls = 0;
  global.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    responseCalls += 1;
    return {
      ok: false,
      status: 503,
      json: async () => ({
        error: {
          message: "模型「gpt-5.5」当前暂无可用上游，请稍后重试"
        }
      })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1,
      index_group_keys: ["item-special"],
      query: "帮我总结“陈平安的鲜红法袍”的信息，包含：持有者"
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.finalResult.includes("系统降级"), true);
    assert.equal(result.finalResult.includes("陈平安持有并穿着鲜红法袍"), true);
    assert.equal(result.source_stats.l2_query_merge_fallback_used, true);
    assert.equal(responseCalls >= 3, true);
    const fallbackTrace = result.sourceTrace.find((trace) => trace.fallback_reason === "summary_model_unavailable");
    assert.ok(fallbackTrace, "fallback trace should expose OpenAI model unavailable reason");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    global.fetch = previousFetch;
  }
});

test("L2 query falls back locally after OpenAI HTTP 504 retries", async () => {
  const bookId = "book-l2-query-openai-504-fallback";
  db.createBookIndexGroup(bookId, {
    group_key: "item-special",
    name: "物件专项",
    l2_index_prompt: "物件专项事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 1,
    title: "第1章",
    content: "第1章原文不应被 L2 提问读取"
  });
  const chapter = db.getChapterMetadata(bookId, 1);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "item-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "陈平安的鲜红法袍",
      aliases: ["鲜红法袍"],
      tags: ["道具", "法袍"],
      related_entities: ["陈平安"],
      fact_type: "ownership",
      fact: "陈平安持有并穿着鲜红法袍。",
      evidence: ["第1章证据：陈平安穿着鲜红法袍。"],
      importance: 0.95,
      confidence: 0.95
    }]
  });

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousFetch = global.fetch;
  let summaryCalls = 0;
  global.fetch = async (url) => {
    if (String(url).includes("/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    summaryCalls += 1;
    return {
      ok: false,
      status: 504,
      json: async () => ({ error: { message: "upstream gateway timeout" } })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1,
      index_group_keys: ["item-special"],
      query: "帮我总结陈平安的鲜红法袍，包含持有者"
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.source_stats.l2_query_summary_provider, "openai");
    assert.equal(result.finalResult.includes("陈平安持有并穿着鲜红法袍"), true);
    assert.ok(summaryCalls >= 3, "OpenAI 504 should exhaust the summary-stage retries");
    const fallbackTrace = result.sourceTrace.find((trace) => trace.fallback_reason === "summary_upstream_5xx");
    assert.ok(fallbackTrace, "fallback trace should expose the upstream 5xx reason");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    global.fetch = previousFetch;
  }
});

test("L2 query target dossier uses conservative Dify chunk inputs", async () => {
  const bookId = "book-l2-query-target-dify-budget";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 180; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: "笼中雀",
        aliases: ["本命飞剑笼中雀"],
        tags: ["飞剑", "笼中雀", "设定"],
        related_entities: ["宁姚"],
        fact_type: chapterIndex % 5 === 0 ? "combat_record" : "ability",
        fact: `第${chapterIndex}章笼中雀事实：笼中雀是目标飞剑，记录持有者、能力、神通、战斗记录和来源线索。${"补充设定材料用于制造 Dify 输入压力。".repeat(12)}`,
        evidence: [`第${chapterIndex}章证据：笼中雀相关事实。`],
        importance: 0.8,
        confidence: 0.85
      }]
    });
  }

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousOpenAiKey = appConfig.config.openai.apiKey;
  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("/parameters")) {
      return { ok: true, status: 200, json: async () => ({ user_input_form: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.inputs.context_json;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    assert.ok(summaryInput.length <= 22000, `Dify L2 query chunk exceeded conservative budget: ${summaryInput.length}`);
    const isFinalMerge = summaryInput.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        data: {
          outputs: {
            text: isFinalMerge ? "## 笼中雀设定\n已合并全部分块。" : "## 局部笼中雀事实\n本批次保留笼中雀目标事实。"
          }
        }
      })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    appConfig.config.openai.apiKey = "";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 180,
      index_group_keys: ["sword-special"],
      query: "帮我总结飞剑“笼中雀”的全部相关事实，包含：持有者、首次出场时间和地点、飞剑外观、来历起源、战斗能力和特性、核心神通、战斗记录"
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "笼中雀");
    assert.equal(result.source_stats.l2_query_chunk_input_budget, 20000);
    assert.ok(result.source_stats.l2_query_chunk_count > 1);
    assert.equal(result.source_stats.target_recalled_facts, 180);
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    appConfig.config.openai.apiKey = previousOpenAiKey;
    global.fetch = previousFetch;
  }
});

test("L2 query falls back to local fact markdown when a Dify batch returns empty text", async () => {
  const bookId = "book-l2-query-dify-empty-batch-fallback";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 140; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    const marker = chapterIndex === 80 ? "DIFY_EMPTY_MARKER" : "";
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: "笼中雀",
        aliases: ["本命飞剑笼中雀"],
        tags: ["飞剑", "笼中雀"],
        related_entities: ["宁姚"],
        fact_type: chapterIndex % 3 === 0 ? "combat_record" : "ability",
        fact: `第${chapterIndex}章笼中雀事实：${marker} 笼中雀相关 L2 事实，用于验证 Dify 分块空输出不会拖垮整次查询。${"补充材料。".repeat(12)}`,
        evidence: [`第${chapterIndex}章证据：笼中雀相关事实。`],
        importance: 0.8,
        confidence: 0.85
      }]
    });
  }

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousOpenAiKey = appConfig.config.openai.apiKey;
  const previousFetch = global.fetch;
  const emptyInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("/parameters")) {
      return { ok: true, status: 200, json: async () => ({ user_input_form: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.inputs.context_json;
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    if (summaryInput.includes("DIFY_EMPTY_MARKER")) {
      emptyInputs.push(summaryInput);
      return { ok: true, json: async () => ({ data: { outputs: { text: "" } } }) };
    }
    const isFinalMerge = summaryInput.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        data: {
          outputs: {
            text: isFinalMerge ? "## 笼中雀设定\n合并完成。" : "## 局部笼中雀事实\n本批次正常完成。"
          }
        }
      })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    appConfig.config.openai.apiKey = "";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 140,
      index_group_keys: ["sword-special"],
      query: "帮我总结飞剑“笼中雀”的全部相关事实，包含：持有者、首次出场时间和地点、飞剑外观、来历起源、战斗能力和特性、核心神通、战斗记录"
    });
    await waitForTask(analysis);
    assert.ok(emptyInputs.length >= 3, "Dify empty batch should exhaust short retries before fallback");
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.source_stats.l2_query_batch_fallback_count, 1);
    assert.equal(result.summaryParts.some((part) => part.status === "failed"), false);
    const fallbackTrace = result.sourceTrace.find((trace) => trace.fallback_reason === "dify_empty_text");
    assert.ok(fallbackTrace, "fallback trace should expose Dify empty text reason");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    appConfig.config.openai.apiKey = previousOpenAiKey;
    global.fetch = previousFetch;
  }
});

test("L2 query Dify direct empty summary falls back with L2 query trace reason", async () => {
  const bookId = "book-l2-query-dify-direct-label";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  await db.saveEncryptedChapter({
    bookId,
    chapterIndex: 1,
    title: "第1章",
    content: "第1章原文不应被 L2 提问读取"
  });
  const chapter = db.getChapterMetadata(bookId, 1);
  await db.saveL2ChapterFacts({
    bookId,
    indexGroupKey: "sword-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "other",
      entity: "笼中雀",
      aliases: ["本命飞剑笼中雀"],
      tags: ["飞剑", "笼中雀"],
      related_entities: ["宁姚"],
      fact_type: "ability",
      fact: "第1章笼中雀事实：笼中雀相关 L2 事实，用于验证 L2 提问错误标签。",
      evidence: ["第1章证据：笼中雀相关事实。"],
      importance: 0.8,
      confidence: 0.85
    }]
  });

  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousOpenAiKey = appConfig.config.openai.apiKey;
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes("/parameters")) {
      return { ok: true, status: 200, json: async () => ({ user_input_form: [] }) };
    }
    return { ok: true, json: async () => ({ data: { outputs: { text: "" } } }) };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    appConfig.config.openai.apiKey = "";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1,
      index_group_keys: ["sword-special"],
      query: "帮我总结飞剑“笼中雀”的相关事实"
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.finalResult.includes("系统降级"), true);
    assert.equal(result.finalResult.includes("第1章笼中雀事实"), true);
    assert.equal(result.source_stats.l2_query_merge_fallback_used, true);
    const fallbackTrace = result.sourceTrace.find((trace) => trace.fallback_reason === "dify_empty_text");
    assert.ok(fallbackTrace, "fallback trace should expose Dify empty text reason");
  } finally {
    appConfig.config.indexing.analysisProvider = previousProvider;
    appConfig.config.openai.apiKey = previousOpenAiKey;
    global.fetch = previousFetch;
  }
});

test("L2 query analysis does not treat broad collection queries as a single target subject", async () => {
  const bookId = "book-l2-query-broad-collection";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 220; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: `飞剑${chapterIndex}`,
        aliases: ["飞剑"],
        tags: ["飞剑", "剑类"],
        related_entities: [`持有者${chapterIndex}`],
        fact_type: "ownership",
        fact: `第${chapterIndex}章飞剑事实：飞剑${chapterIndex}由持有者${chapterIndex}持有，用于集合型飞剑清单召回。`,
        evidence: [`第${chapterIndex}章证据`],
        importance: 0.5,
        confidence: 0.8
      }]
    });
  }

  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    assert.ok(summaryInput.length <= 28000, `summary input exceeded budget: ${summaryInput.length}`);
    const isFinalMerge = summaryInput.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_query_broad_collection_${summaryInputs.length}`,
        output: [{ content: [{ type: "output_text", text: isFinalMerge ? "## 飞剑清单\n已按重要程度提取前 50 把飞剑，覆盖到第220章。" : "## 局部飞剑候选\n本批次提取飞剑名称、持有者和重要程度候选。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 220,
      index_group_keys: ["sword-special"],
      query: "提取飞剑信息，包含飞剑名称、持有者、重要程度以及描述下为什么重要。\n提取你总结的最重要的前 50 把飞剑"
    });
    await waitForTask(analysis);
    assert.ok(summaryInputs.length > 1, "collection query should run in chunks instead of a single capped summary");
    assert.equal(summaryInputs.some((input) => input.includes("第220章飞剑事实")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "");
    assert.equal(result.source_stats.target_candidate_facts, 0);
    assert.equal(result.source_stats.target_selected_facts, 0);
    assert.equal(result.source_stats.recalled_facts, 220);
    assert.equal(result.source_stats.l2_query_collection_mode, true);
    assert.equal(result.source_stats.l2_query_material_mode, "collection_chunked");
    assert.equal(result.source_stats.l2_query_dropped_after_recall_limit, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query martial stage collection recalls facts for per-stage top people requests", async () => {
  const bookId = "book-l2-query-martial-stage-top";
  await seedMartialCultivationFacts(bookId);

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    assert.equal(summaryInput.includes("章节原文："), false);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_martial_stage_top",
        output: [{ content: [{ type: "output_text", text: "## 武夫境界代表人物\n已按境界整理朱敛、裴钱、陈平安等人物。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 80,
      index_group_keys: ["martial-special"],
      query: "武夫每个境界最强的人取前三，需要有人名，以及人物介绍"
    });
    await waitForTask(analysis);
    assert.equal(summaryInput.includes("武夫第七境"), true);
    assert.equal(summaryInput.includes("武夫第八境"), true);
    assert.equal(summaryInput.includes("止境"), true);
    assert.equal(summaryInput.includes("朱敛"), true);
    assert.equal(summaryInput.includes("裴钱"), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.l2_query_collection_mode, true);
    assert.equal(result.source_stats.target_subject, "");
    assert.ok(result.source_stats.recalled_facts > 0);
    assert.equal(result.source_stats.l2_query_recall_terms.includes("武夫"), true);
    assert.equal(result.source_stats.l2_query_recall_terms.includes("境界"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query martial strongest people request does not become a fake target subject", async () => {
  const bookId = "book-l2-query-martial-strongest";
  await seedMartialCultivationFacts(bookId);

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    return {
      ok: true,
      json: async () => ({
        id: "resp_l2_query_martial_strongest",
        output: [{ content: [{ type: "output_text", text: "## 最强武夫人物\n已召回裴钱、朱敛、陈平安的境界事实。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 80,
      index_group_keys: ["martial-special"],
      query: "最强人物，人物境界"
    });
    await waitForTask(analysis);
    assert.equal(summaryInput.includes("裴钱"), true);
    assert.equal(summaryInput.includes("朱敛"), true);
    assert.equal(summaryInput.includes("陈平安"), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.l2_query_collection_mode, true);
    assert.equal(result.source_stats.target_subject, "");
    assert.notEqual(result.source_stats.target_subject, "人物境界");
    assert.ok(result.source_stats.recalled_facts > 0);
    assert.equal(result.source_stats.l2_query_collection_reason.includes("最强"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("L2 query collection analysis caps full-library candidates with chapter coverage", async () => {
  const bookId = "book-l2-query-collection-cap";
  db.createBookIndexGroup(bookId, {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });
  for (let chapterIndex = 1; chapterIndex <= 1600; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "sword-special",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "other",
        entity: `飞剑${chapterIndex}`,
        aliases: ["飞剑"],
        tags: ["飞剑", "剑类"],
        related_entities: [`持有者${chapterIndex}`],
        fact_type: "ownership",
        fact: `第${chapterIndex}章飞剑事实：飞剑${chapterIndex}由持有者${chapterIndex}持有，用于集合型飞剑清单召回。${"重要性说明。".repeat(4)}`,
        evidence: [`第${chapterIndex}章证据`],
        importance: chapterIndex % 10 === 0 ? 0.95 : 0.55,
        confidence: 0.8
      }]
    });
  }

  const previousFetch = global.fetch;
  const summaryInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const summaryInput = body.input[0].content[0].text;
    summaryInputs.push(summaryInput);
    assert.equal(summaryInput.includes("原文不应被 L2 提问读取"), false);
    assert.ok(summaryInput.length <= 28000, `summary input exceeded budget: ${summaryInput.length}`);
    const isFinalMerge = summaryInput.includes("局部回答 Markdown");
    return {
      ok: true,
      json: async () => ({
        id: `resp_l2_query_collection_cap_${summaryInputs.length}`,
        output: [{ content: [{ type: "output_text", text: isFinalMerge ? "## 飞剑清单\n已从覆盖采样候选中提取前 50 把飞剑。" : "## 局部飞剑候选\n本批次提取飞剑候选。" }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "l2_query",
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 1600,
      index_group_keys: ["sword-special"],
      query: "提取飞剑信息，包含飞剑名称、持有者、重要程度以及描述下为什么重要。\n提取你总结的最重要的前 50 把飞剑"
    });
    await waitForTask(analysis);
    assert.equal(summaryInputs.some((input) => input.includes("第1600章飞剑事实")), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.l2_query_collection_mode, true);
    assert.equal(result.source_stats.l2_query_collection_candidate_facts, 1600);
    assert.equal(result.source_stats.recalled_facts, 1200);
    assert.equal(result.source_stats.l2_query_collection_recall_limit, 1200);
    assert.equal(result.source_stats.l2_query_dropped_after_recall_limit, 400);
    assert.ok(result.source_stats.l2_query_chunk_count < 30);
  } finally {
    global.fetch = previousFetch;
  }
});

async function seedMartialCultivationFacts(bookId) {
  db.createBookIndexGroup(bookId, {
    group_key: "martial-special",
    name: "修炼体系-武夫专项",
    l2_index_prompt: "只提取修炼体系、武夫境界、代表人物和境界变化相关 L2 事实。"
  });
  const rows = [
    {
      chapterIndex: 10,
      entity: "武夫第七境",
      fact_type: "representative_candidate",
      fact: "朱敛认为武夫第七境是纯粹武夫的一道大门槛，朱敛本人具备跨过这道门槛的武学理解。",
      tags: ["武夫", "境界体系", "七境", "代表人物"],
      related_entities: ["朱敛"]
    },
    {
      chapterIndex: 20,
      entity: "武夫第八境",
      fact_type: "representative_candidate",
      fact: "卢白象、魏羡、种秋均为远游境武夫，远游境对应武夫第八境。",
      tags: ["武夫", "境界体系", "八境", "远游境", "代表人物"],
      related_entities: ["卢白象", "魏羡", "种秋"]
    },
    {
      chapterIndex: 30,
      entity: "止境",
      fact_type: "representative_candidate",
      fact: "裴钱是一位止境武夫，止境是武夫体系中的高阶境界。",
      tags: ["武夫", "境界体系", "止境", "代表人物"],
      related_entities: ["裴钱"]
    },
    {
      chapterIndex: 40,
      entity: "武夫第十境",
      fact_type: "representative_candidate",
      fact: "陈平安被明确提及为十境武夫，武夫修为已至第十境。",
      tags: ["武夫", "境界体系", "十境", "代表人物"],
      related_entities: ["陈平安"]
    }
  ];
  for (const row of rows) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex: row.chapterIndex,
      title: `第${row.chapterIndex}章`,
      content: `第${row.chapterIndex}章原文不应被 L2 提问读取`
    });
    const chapter = db.getChapterMetadata(bookId, row.chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      indexGroupKey: "martial-special",
      chapterIndex: row.chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-martial-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "cultivation",
        entity: row.entity,
        aliases: [],
        tags: row.tags,
        related_entities: row.related_entities,
        fact_type: row.fact_type,
        fact: row.fact,
        evidence: [row.fact.slice(0, 30)],
        importance: 0.95,
        confidence: 1
      }]
    });
  }
}

test("balanced index analysis reviews only budgeted high-risk chapters", async () => {
  for (const chapterIndex of [1, 2, 3]) {
    await db.saveEncryptedChapter({
      bookId: "book-balanced-index",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-balanced-index", chapterIndex);
    await db.saveL2ChapterFacts({
      bookId: "book-balanced-index",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: "陈平安",
        fact_type: "risk",
        fact: `第${chapterIndex}章事实`,
        evidence: [`证据${chapterIndex}`],
        importance: chapterIndex === 2 ? 0.95 : 0.4,
        confidence: chapterIndex === 2 ? 0.2 : 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  const reviewedInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    const text = body.input[0].content[0].text;
    if (formatName === "l2_source_review") {
      reviewedInputs.push(text);
      return {
        ok: true,
        json: async () => ({
          id: "resp_review",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ facts: [{
            category: "character",
            entity: "陈平安",
            aliases: [],
            tags: [],
            related_entities: [],
            fact_type: "review",
            fact: "复核事实",
            evidence: ["复核"],
            importance: 0.9,
            confidence: 0.9
          }] }) }] }]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: "resp_balanced_summary",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "平衡汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 1,
      book_id: "book-balanced-index",
      start_chapter: 1,
      end_chapter: 3
    });
    await waitForTask(analysis);
    assert.equal(reviewedInputs.length, 1);
    assert.equal(reviewedInputs[0].includes("第2章原文"), true);
    assert.equal(reviewedInputs[0].includes("第1章原文"), false);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.source_stats, undefined);
    assert.equal(result.source_stats.source_review_chapters, 1);
    assert.equal(result.source_stats.source_review_budget, 1);
    const storedFacts = await db.listL2Facts({
      bookId: "book-balanced-index",
      startChapter: 2,
      endChapter: 2,
      entities: ["陈平安"],
      includeContent: true
    });
    assert.equal(storedFacts.some((fact) => fact.fact === "第2章事实"), true);
    assert.equal(storedFacts.some((fact) => fact.fact === "复核事实"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced index analysis recalls multiple prompt entities and falls back when first quoted term is book title", async () => {
  for (const chapterIndex of [1, 2, 3, 4]) {
    await db.saveEncryptedChapter({
      bookId: "book-multi-entity-index",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-multi-entity-index", chapterIndex);
    const facts = chapterIndex === 1
      ? [{
        category: "character",
        entity: "剑来",
        fact_type: "book_title_noise",
        fact: "书名噪音事实。",
        evidence: ["剑来"],
        importance: 0.2,
        confidence: 0.9
      }]
      : [{
        category: chapterIndex === 4 ? "item" : "character",
        entity: chapterIndex === 4 ? "本命飞剑" : "陈平安",
        tags: chapterIndex === 4 ? ["飞剑"] : ["本命飞剑"],
        related_entities: ["陈平安"],
        fact_type: "target_fact",
        fact: `第${chapterIndex}章陈平安本命飞剑事实`,
        evidence: [`证据${chapterIndex}`],
        importance: 0.85,
        confidence: 0.85
      }];
    await db.saveL2ChapterFacts({
      bookId: "book-multi-entity-index",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts
    });
  }

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (formatName === "l2_source_review") {
      return {
        ok: true,
        json: async () => ({
          id: "resp_multi_entity_review",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ facts: [] }) }] }]
        })
      };
    }
    summaryInput = body.input[0].content[0].text;
    return {
      ok: true,
      json: async () => ({
        id: "resp_multi_entity_summary",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "多主体汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-multi-entity-index",
      start_chapter: 1,
      end_chapter: 4,
      prompt: {
        summary_prompt: "请分析《剑来》中陈平安本命飞剑相关信息，重点关注人物、物品、关系。"
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.recalled_facts >= 3, true);
    assert.equal(result.source_stats.entity_queries.includes("陈平安本命飞剑"), true);
    assert.equal(result.source_stats.entity_query, "陈平安本命飞剑");
    assert.equal(result.source_stats.recall_fallback_used, true);
    assert.equal(summaryInput.includes("陈平安本命飞剑事实"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced index analysis routes through L1 matches before loading L2 facts", async () => {
  for (const chapterIndex of [1, 2, 3, 4]) {
    await db.saveEncryptedChapter({
      bookId: "book-l1-routed-index",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-l1-routed-index", chapterIndex);
    db.saveL1ChapterIndex({
      bookId: "book-l1-routed-index",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l1-v1-chapter-window-10",
      value: {
        summary: chapterIndex === 2 || chapterIndex === 4 ? "陈平安本命飞剑相关路标" : "普通剧情路标",
        keywords: chapterIndex === 2 || chapterIndex === 4 ? ["陈平安", "本命飞剑"] : ["普通剧情"],
        entities: chapterIndex === 2 || chapterIndex === 4 ? ["陈平安", "本命飞剑"] : ["路人"],
        key_events: [],
        items_places_orgs: [],
        open_questions: [],
        confidence: 0.9
      }
    });
    await db.saveL2ChapterFacts({
      bookId: "book-l1-routed-index",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: chapterIndex === 2 || chapterIndex === 4 ? "陈平安" : "路人",
        tags: chapterIndex === 2 || chapterIndex === 4 ? ["本命飞剑"] : ["普通剧情"],
        related_entities: [],
        fact_type: "route_fact",
        fact: `第${chapterIndex}章事实`,
        evidence: [`证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    return {
      ok: true,
      json: async () => ({
        id: "resp_l1_routed_summary",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "L1 路由汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-l1-routed-index",
      start_chapter: 1,
      end_chapter: 4,
      prompt: {
        summary_prompt: "请分析陈平安本命飞剑相关信息。"
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(result.source_stats.l1_matched_chapters, [2, 4]);
    assert.equal(result.source_stats.l1_route_enabled, true);
    assert.equal(result.source_stats.recalled_chapters, 2);
    assert.equal(summaryInput.includes("第2章事实"), true);
    assert.equal(summaryInput.includes("第4章事实"), true);
    assert.equal(summaryInput.includes("第1章事实"), false);
    assert.equal(summaryInput.includes("第3章事实"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced index analysis routes through structured L1 route signals", async () => {
  for (const chapterIndex of [1, 2, 3]) {
    await db.saveEncryptedChapter({
      bookId: "book-l1-structured-route",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-l1-structured-route", chapterIndex);
    db.saveL1ChapterIndex({
      bookId: "book-l1-structured-route",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l1-route-v1",
      value: {
        route_schema_version: "l1-route-v1",
        route_entities: chapterIndex === 3
          ? [{ name: "云筝", type: "character", aliases: ["女主"], role: "核心角色", note: "外貌变化" }]
          : [{ name: "路人", type: "character", aliases: [], role: "", note: "" }],
        route_keywords: chapterIndex === 3 ? ["云筝", "外貌", "形象"] : ["普通剧情"],
        signals: chapterIndex === 3
          ? [{ category: "character", strength: 0.9, entities: ["云筝"], keywords: ["外貌"], reason: "角色外貌信号" }]
          : [{ category: "event", strength: 0.2, entities: [], keywords: ["普通剧情"], reason: "低强度事件" }],
        category_scores: {
          character: chapterIndex === 3 ? 0.9 : 0.1,
          relationship: 0,
          cultivation: 0,
          force: 0,
          item: 0,
          location: 0,
          event: chapterIndex === 3 ? 0.2 : 0.3,
          foreshadowing: 0,
          other: 0
        }
      }
    });
    await db.saveL2ChapterFacts({
      bookId: "book-l1-structured-route",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: chapterIndex === 3 ? "云筝" : "路人",
        tags: chapterIndex === 3 ? ["外貌"] : ["普通剧情"],
        related_entities: [],
        fact_type: "appearance",
        fact: `第${chapterIndex}章结构化路由事实`,
        evidence: [`证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let summaryInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    summaryInput = body.input[0].content[0].text;
    return {
      ok: true,
      json: async () => ({
        id: "resp_structured_l1_route",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "结构化路由汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-l1-structured-route",
      start_chapter: 1,
      end_chapter: 3,
      prompt: {
        summary_prompt: "请分析云筝外貌资料。"
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(result.source_stats.l1_matched_chapters, [3]);
    assert.equal(result.source_stats.l1_route_enabled, true);
    assert.equal(summaryInput.includes("第3章结构化路由事实"), true);
    assert.equal(summaryInput.includes("第1章结构化路由事实"), false);
    assert.equal(summaryInput.includes("第2章结构化路由事实"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced index analysis splits custom JSON final summary by top-level fields", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-balanced-field-summary",
    chapterIndex: 1,
    title: "第一章",
    content: "云筝外貌描写。"
  });
  const chapter = db.getChapterMetadata("book-balanced-field-summary", 1);
  db.saveL1ChapterIndex({
    bookId: "book-balanced-field-summary",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "云筝外貌资料路标",
      keywords: ["云筝", "外貌"],
      entities: ["云筝"],
      key_events: [],
      items_places_orgs: [],
      open_questions: [],
      confidence: 0.9
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "book-balanced-field-summary",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "云筝",
      tags: ["外貌"],
      related_entities: [],
      fact_type: "appearance",
      fact: "云筝具有可用于生图的外貌资料。",
      evidence: ["外貌描写"],
      importance: 0.9,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  const generatedFields = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "custom_final_analysis" || formatName === "final_analysis") {
      throw new Error("Balanced custom JSON index analysis should split final summary by fields");
    }
    assert.equal(formatName.startsWith("custom_field_"), true);
    assert.equal(text.includes("证据包素材 JSON"), true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    if (fieldName === "core_characters") {
      assert.equal(text.includes("云筝具有可用于生图的外貌资料"), true);
    }
    generatedFields.push(fieldName);
    const values = {
      core_characters: [{ name: "云筝" }],
      uncertainties: []
    };
    return {
      ok: true,
      json: async () => ({
        id: `resp_balanced_field_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: values[fieldName] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-balanced-field-summary",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出人物形象资料。",
          "{",
          "  \"core_characters\": [],",
          "  \"uncertainties\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(generatedFields.sort(), ["core_characters", "uncertainties"]);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(Object.keys(result.finalResult).sort(), ["core_characters", "uncertainties"]);
    assert.equal(result.finalResult.core_characters[0].name, "云筝");
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced index analysis infers declared JSON fields and ignores legacy output schema", async () => {
  for (const chapterIndex of [1, 2]) {
    await db.saveEncryptedChapter({
      bookId: "book-balanced-declared-fields",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-balanced-declared-fields", chapterIndex);
    db.saveL1ChapterIndex({
      bookId: "book-balanced-declared-fields",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l1-v1-chapter-window-10",
      value: {
        summary: chapterIndex === 1 ? "云筝外貌资料路标" : "路人普通路标",
        keywords: chapterIndex === 1 ? ["云筝", "外貌"] : ["路人"],
        entities: chapterIndex === 1 ? ["云筝"] : ["路人"],
        key_events: [],
        items_places_orgs: [],
        open_questions: [],
        confidence: 0.9
      }
    });
    await db.saveL2ChapterFacts({
      bookId: "book-balanced-declared-fields",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: chapterIndex === 1 ? "云筝" : "路人",
        tags: chapterIndex === 1 ? ["外貌"] : ["无关"],
        related_entities: [],
        fact_type: "appearance",
        fact: chapterIndex === 1 ? "云筝具有明确外貌资料。" : "路人事实不应进入核心字段素材。",
        evidence: [`证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  const generatedFields = [];
  const fieldInputs = new Map();
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "custom_final_analysis" || formatName === "final_analysis") {
      throw new Error("Declared JSON fields should split by fields instead of using legacy output schema");
    }
    assert.equal(formatName.startsWith("custom_field_"), true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    generatedFields.push(fieldName);
    fieldInputs.set(fieldName, text);
    const values = {
      book_id: "book-balanced-declared-fields",
      book_name: "字段声明测试书",
      task: "人物外貌",
      core_characters: [{ name: "云筝" }],
      important_characters: [],
      minor_characters: [],
      uncertainties: []
    };
    return {
      ok: true,
      json: async () => ({
        id: `resp_declared_field_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: values[fieldName] }) }] }]
      })
    };
  };

  try {
    db.ensureBook("book-balanced-declared-fields", "字段声明测试书");
    const legacySchema = {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        items: { type: "array", items: { type: "object" } },
        failed_chapters: { type: "array", items: { type: "integer" } }
      },
      required: ["title", "summary", "items", "failed_chapters"]
    };
    const analysis = workflows.startAnalysisTask({
      name: "人物外貌",
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-balanced-declared-fields",
      start_chapter: 1,
      end_chapter: 2,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "核心角色“云筝”。",
          "字段包括：",
          "book_id、book_name、task、core_characters、important_characters、minor_characters、uncertainties。",
          "",
          "core_characters 每项包含角色名称和外貌描述。"
        ].join("\n"),
        output_schema: JSON.stringify(legacySchema)
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(generatedFields.sort(), [
      "core_characters",
      "important_characters",
      "minor_characters",
      "uncertainties"
    ]);
    assert.equal(fieldInputs.get("core_characters").includes("云筝具有明确外貌资料"), true);
    assert.equal(fieldInputs.get("core_characters").includes("路人事实不应进入核心字段素材"), false);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.book_id, "book-balanced-declared-fields");
    assert.equal(result.finalResult.book_name, "字段声明测试书");
    assert.equal(result.finalResult.task, "人物外貌");
    assert.equal(result.finalResult.core_characters[0].name, "云筝");
    assert.equal(Object.hasOwn(result.finalResult, "title"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("balanced custom JSON summary persists and resumes failed field batches only", async () => {
  const factCount = 36;
  for (let chapterIndex = 1; chapterIndex <= factCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-summary-part-resume",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-summary-part-resume", chapterIndex);
    db.saveL1ChapterIndex({
      bookId: "book-summary-part-resume",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l1-v1-chapter-window-10",
      value: {
        summary: "人物资料路标",
        keywords: ["人物", "外貌"],
        entities: [`角色${chapterIndex}`],
        key_events: [],
        items_places_orgs: [],
        open_questions: [],
        confidence: 0.9
      }
    });
    await db.saveL2ChapterFacts({
      bookId: "book-summary-part-resume",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: `角色${chapterIndex}`,
        tags: ["外貌"],
        related_entities: [],
        fact_type: "appearance",
        fact: `角色${chapterIndex}外貌事实${"很长".repeat(180)}`,
        evidence: [`证据${chapterIndex}${"内容".repeat(80)}`],
        importance: 0.8,
        confidence: 0.85
      }]
    });
  }

  const previousFetch = global.fetch;
  const callCounts = new Map();
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "chapter_result") {
      const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
      return {
        ok: true,
        json: async () => ({
          id: `resp_stage_timeline_chapter_${chapterIndex}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            chapter_index: chapterIndex,
            chapter_title: `第${chapterIndex}章`,
            summary: `章节${chapterIndex}关键成长经历${"长摘要".repeat(140)}`,
            key_points: [`事件${chapterIndex}${"内容".repeat(100)}`],
            evidence_notes: [`证据${chapterIndex}${"线索".repeat(100)}`]
          }) }] }]
        })
      };
    }
    if (!formatName.startsWith("custom_field_")) {
      throw new Error(`Unexpected format: ${formatName}`);
    }
    const splitMatch = text.match(/"batch":(\d+),"total":(\d+)/);
    const batch = Number(splitMatch?.[1] || 1);
    const fieldName = formatName.replace(/^custom_field_/, "");
    const key = `${fieldName}.${batch}`;
    callCounts.set(key, (callCounts.get(key) || 0) + 1);
    if (fieldName === "characters" && batch === 1 && callCounts.get(key) <= 3) {
      throw new Error("This operation was aborted");
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_${fieldName}_${batch}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: [{ name: `${fieldName}-${batch}` }] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-summary-part-resume",
      start_chapter: 1,
      end_chapter: factCount,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "{",
          "  \"characters\": [],",
          "  \"notes\": []",
          "}"
        ].join("\n")
      }
    });
    await assert.rejects(() => waitForTask(analysis), /This operation was aborted/);
    const failed = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(failed.canResumeSummary, true);
    assert.equal(failed.failedSummaryParts.length, 1);
    assert.equal(failed.summaryProgress.failed, 1);
    assert.equal(callCounts.get("characters.1"), 3);

    const resumed = workflows.resumeAnalysisRunTask(analysis.id);
    await waitForTask(resumed);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.status, "completed");
    assert.equal(result.summaryProgress.failed, 0);
    assert.equal(result.summaryProgress.completed >= 3, true);
    assert.equal(callCounts.get("characters.1"), 4);
    assert.equal(result.finalResult.characters.some((item) => item.name === "characters-1"), true);
    assert.equal(result.finalResult.characters.length >= 1, true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis parameter scalar fields are filled deterministically instead of split as evidence fields", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-deterministic-target-subject",
    chapterIndex: 1,
    title: "第一章",
    content: "云筝外貌描写。"
  });
  const chapter = db.getChapterMetadata("book-deterministic-target-subject", 1);
  db.saveL1ChapterIndex({
    bookId: "book-deterministic-target-subject",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "核心角色云筝外貌资料路标",
      keywords: ["云筝", "外貌"],
      entities: ["云筝"],
      key_events: [],
      items_places_orgs: [],
      open_questions: [],
      confidence: 0.9
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "book-deterministic-target-subject",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "云筝",
      tags: ["外貌"],
      related_entities: [],
      fact_type: "appearance",
      fact: "云筝具有明确外貌资料。",
      evidence: ["外貌描写"],
      importance: 0.9,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  const generatedFields = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    assert.equal(formatName.startsWith("custom_field_"), true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    generatedFields.push(fieldName);
    return {
      ok: true,
      json: async () => ({
        id: `resp_deterministic_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      name: "主体分析",
      book_id: "book-deterministic-target-subject",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "核心角色“云筝”。",
          "{",
          "  \"task\": \"主体分析\",",
          "  \"target_subject\": \"用户指定主体\",",
          "  \"appearance_descriptions\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(generatedFields, ["appearance_descriptions"]);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.task, "主体分析");
    assert.equal(result.finalResult.target_subject, "云筝");
    assert.equal(result.summaryParts.some((part) => part.part_key === "meta.target_subject"), true);
    assert.equal(result.summaryParts.some((part) => part.part_key.startsWith("json.target_subject")), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis stage scalar fields are metadata and compressed evidence feeds content arrays", async () => {
  const chapterCount = 90;
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-stage-timeline-summary",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
  }

  const previousFetch = global.fetch;
  const generatedFields = [];
  let timelineMaterial = null;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "chapter_result") {
      const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
      return {
        ok: true,
        json: async () => ({
          id: `resp_stage_timeline_chapter_${chapterIndex}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            chapter_index: chapterIndex,
            chapter_title: `第${chapterIndex}章`,
            summary: `章节${chapterIndex}关键成长经历${"长摘要".repeat(140)}`,
            key_points: [`事件${chapterIndex}${"内容".repeat(100)}`],
            evidence_notes: [`证据${chapterIndex}${"线索".repeat(100)}`]
          }) }] }]
        })
      };
    }
    if (!formatName.startsWith("custom_field_")) {
      throw new Error(`Unexpected format: ${formatName}`);
    }
    const fieldName = formatName.replace(/^custom_field_/, "");
    generatedFields.push(fieldName);
    if (fieldName === "timeline") {
      timelineMaterial = extractEvidenceMaterial(text);
      assert.equal(Array.isArray(timelineMaterial.evidence_packets), true);
      assert.equal(timelineMaterial.evidence_packets.length > 0, true);
      assert.equal(timelineMaterial.evidence_packets[0].source_type, "chapter_summary");
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_stage_timeline_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: [
            {
              order: 1,
              event: "关键事件",
              event_meaning: "推动主体成长",
              people: [],
              foreshadowing_value: "无"
            }
          ]
        }) }] }]
      })
    };
  };

  try {
    const longChapterPrompt = `请逐章提取与成长经历有关的细节。${"保持章节证据。".repeat(240)}`;
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      book_id: "book-stage-timeline-summary",
      start_chapter: 1,
      end_chapter: chapterCount,
      prompt: {
        chapter_prompt: longChapterPrompt,
        summary_prompt: [
          "请围绕主角在“骊珠洞天阶段”的成长经历输出紧凑 JSON。",
          "{",
          "  \"book_name\": \"测试书\",",
          "  \"subject\": \"陈平安\",",
          "  \"stage\": \"骊珠洞天阶段\",",
          "  \"timeline\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(generatedFields, ["timeline"]);
    assert.notEqual(timelineMaterial, null);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.stage, "骊珠洞天阶段");
    assert.equal(result.finalResult.timeline.length, 1);
    assert.equal(result.summaryParts.some((part) => part.part_key === "meta.stage"), true);
    assert.equal(result.summaryParts.some((part) => part.part_key.startsWith("json.stage")), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("content array fields with available evidence cannot complete empty", async () => {
  for (const chapterIndex of [1, 2, 3]) {
    await db.saveEncryptedChapter({
      bookId: "book-empty-content-array-rejected",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-empty-content-array-rejected", chapterIndex);
    db.saveL1ChapterIndex({
      bookId: "book-empty-content-array-rejected",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l1-v1-chapter-window-10",
      value: {
        summary: "关键事件路标",
        keywords: ["事件"],
        entities: ["陈平安"],
        key_events: ["关键事件"],
        items_places_orgs: [],
        open_questions: [],
        confidence: 0.9
      }
    });
    await db.saveL2ChapterFacts({
      bookId: "book-empty-content-array-rejected",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "event",
        entity: "陈平安",
        tags: ["成长"],
        related_entities: [],
        fact_type: "experience",
        fact: `第${chapterIndex}章关键成长事件。`,
        evidence: [`证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let timelineCalls = 0;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    assert.equal(formatName, "custom_field_timeline");
    timelineCalls += 1;
    return {
      ok: true,
      json: async () => ({
        id: `resp_empty_timeline_${timelineCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ timeline: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-empty-content-array-rejected",
      start_chapter: 1,
      end_chapter: 3,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "{",
          "  \"stage\": \"早期阶段\",",
          "  \"timeline\": []",
          "}"
        ].join("\n")
      }
    });
    await assert.rejects(() => waitForTask(analysis), /timeline 有可用证据但结果为空/);
    await waitForTerminalTask(analysis);
    assert.equal(analysis.status, "failed");
    assert.equal(timelineCalls, 3);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult, null);
    assert.equal(result.canResumeSummary, true);
    assert.equal(result.summaryParts.some((part) => part.part_key === "meta.stage"), true);
    assert.equal(result.failedSummaryParts.some((part) => part.part_key === "json.timeline.merge"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis target fields support category scoped tasks", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-category-target",
    chapterIndex: 1,
    title: "第一章",
    content: "飞剑设定。"
  });
  const chapter = db.getChapterMetadata("book-category-target", 1);
  db.saveL1ChapterIndex({
    bookId: "book-category-target",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "飞剑设定路标",
      keywords: ["飞剑", "本命物"],
      entities: ["飞剑"],
      key_events: [],
      items_places_orgs: ["飞剑"],
      open_questions: [],
      confidence: 0.9
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "book-category-target",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "飞剑",
      tags: ["本命物"],
      related_entities: [],
      fact_type: "item_setting",
      fact: "飞剑具有体系性设定。",
      evidence: ["飞剑设定"],
      importance: 0.9,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  const generatedFields = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    assert.equal(formatName.startsWith("custom_field_"), true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    generatedFields.push(fieldName);
    return {
      ok: true,
      json: async () => ({
        id: `resp_category_target_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: [] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      name: "飞剑设定",
      book_id: "book-category-target",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "分析目标：梳理小说中的所有飞剑。",
          "{",
          "  \"task\": \"飞剑设定\",",
          "  \"target_subject\": \"用户指定主体\",",
          "  \"items\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(generatedFields, ["items"]);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.target_subject, "所有飞剑");
  } finally {
    global.fetch = previousFetch;
  }
});

test("unfilled analysis parameter placeholders fail before expensive field generation", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-unfilled-target-placeholder",
    chapterIndex: 1,
    title: "第一章",
    content: "外貌描写。"
  });
  const chapter = db.getChapterMetadata("book-unfilled-target-placeholder", 1);
  db.saveL1ChapterIndex({
    bookId: "book-unfilled-target-placeholder",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-v1-chapter-window-10",
    value: {
      summary: "外貌资料路标",
      keywords: ["外貌"],
      entities: [],
      key_events: [],
      items_places_orgs: [],
      open_questions: [],
      confidence: 0.9
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "book-unfilled-target-placeholder",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "character",
      entity: "未指定人物",
      fact_type: "appearance",
      fact: "存在外貌事实。",
      evidence: ["外貌描写"],
      importance: 0.8,
      confidence: 0.8
    }]
  });

  const previousFetch = global.fetch;
  let fieldCalls = 0;
  global.fetch = async (url) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    fieldCalls += 1;
    throw new Error("field generation should not run");
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-unfilled-target-placeholder",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "请输出合法 JSON。",
          "{",
          "  \"target_subject\": \"用户指定主体\",",
          "  \"appearance_descriptions\": []",
          "}"
        ].join("\n")
      }
    });
    await assert.rejects(() => waitForTask(analysis), /target_subject.*具体分析对象\/目标范围/);
    assert.equal(fieldCalls, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("final summary field requests use budgeted evidence packets", async () => {
  const factCount = 28;
  for (let chapterIndex = 1; chapterIndex <= factCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-budgeted-evidence-packets",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-budgeted-evidence-packets", chapterIndex);
    await db.saveL2ChapterFacts({
      bookId: "book-budgeted-evidence-packets",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: `角色${chapterIndex}`,
        tags: ["外貌", "人物"],
        related_entities: ["云筝"],
        fact_type: "appearance",
        fact: `角色${chapterIndex}人物外貌事实${"内容".repeat(220)}`,
        evidence: [`证据${chapterIndex}${"摘记".repeat(100)}`],
        importance: 0.7,
        confidence: 0.8
      }]
    });
  }

  const previousFetch = global.fetch;
  const capturedMaterials = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    assert.equal(text.length <= 28_000, true);
    if (formatName.startsWith("custom_field_")) {
      const fieldName = formatName.replace(/^custom_field_/, "");
      const material = extractEvidenceMaterial(text);
      capturedMaterials.push(material);
      assert.equal(Object.hasOwn(material, "facts"), false);
      assert.equal(Object.hasOwn(material, "compressedResults"), false);
      assert.equal(Array.isArray(material.evidence_packets), true);
      assert.equal(material.evidence_packets.length > 0, true);
      assert.equal(material.evidence_packets[0].source_type, "l2_fact");
      assert.equal(typeof material.evidence_packets[0].chapter_index, "number");
      assert.equal(typeof material.evidence_packets[0].subject, "string");
      return {
        ok: true,
        json: async () => ({
          id: `resp_budgeted_${formatName}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: fieldName === "characters" ? [{ name: "角色1" }] : ["已处理"] }) }] }]
        })
      };
    }
    throw new Error(`Unexpected format: ${formatName}`);
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-budgeted-evidence-packets",
      start_chapter: 1,
      end_chapter: factCount,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出人物外貌资料。",
          "{",
          "  \"characters\": [],",
          "  \"notes\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(capturedMaterials.length >= 2, true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.sourceTraceSummary.evidence_packet_count > 0, true);
    assert.equal(result.sourceTraceSummary.source_types.l2_fact > 0, true);
    assert.equal(result.sourceTrace.some((trace) => trace.stage === "json_field_batch"), true);
    assert.equal(JSON.stringify(result.sourceTrace).includes("人物外貌事实"), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("final summary array batches merge duplicate subjects and apply global limits", async () => {
  const factCount = 24;
  for (let chapterIndex = 1; chapterIndex <= factCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-array-subject-merge",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-array-subject-merge", chapterIndex);
    await db.saveL2ChapterFacts({
      bookId: "book-array-subject-merge",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: chapterIndex % 2 ? "云筝" : "容烁",
        tags: ["外貌", "人物"],
        related_entities: [],
        fact_type: "appearance",
        fact: `人物形象事实${chapterIndex}${"内容".repeat(220)}`,
        evidence: [`证据${chapterIndex}${"摘记".repeat(100)}`],
        importance: 0.9,
        confidence: 0.85
      }]
    });
  }

  const previousFetch = global.fetch;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (!formatName.startsWith("custom_field_")) {
      throw new Error(`Unexpected format: ${formatName}`);
    }
    const fieldName = formatName.replace(/^custom_field_/, "");
    if (fieldName === "characters") {
      return {
        ok: true,
        json: async () => ({
          id: `resp_array_merge_${formatName}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            characters: [
              { name: "云筝", role_level: "核心角色", identity: "主角", appearance: `红衣少女，眼神凌厉，${"外貌".repeat(80)}`, reliability: "确定事实" },
              { name: "容烁", role_level: "核心角色", identity: "重要角色", appearance: "气质冷淡", reliability: "合理归纳" }
            ]
          }) }] }]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_array_merge_${formatName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: "ok" }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-array-subject-merge",
      start_chapter: 1,
      end_chapter: factCount,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出人物资料。",
          "characters 最多 2 个。",
          "appearance 控制在 30 字以内。",
          "{",
          "  \"characters\": [],",
          "  \"notes\": \"\"",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.characters.length, 2);
    assert.deepEqual(result.finalResult.characters.map((item) => item.name).sort(), ["云筝", "容烁"]);
    assert.equal(result.finalResult.characters.every((item) => item.appearance.length <= 30), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("final summary array merge is generic for non-character entity fields", async () => {
  const factCount = 20;
  for (let chapterIndex = 1; chapterIndex <= factCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-generic-array-merge",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-generic-array-merge", chapterIndex);
    await db.saveL2ChapterFacts({
      bookId: "book-generic-array-merge",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: chapterIndex % 2 ? "笼中雀" : "井中月",
        tags: ["飞剑"],
        related_entities: [],
        fact_type: "item_setting",
        fact: `飞剑设定事实${chapterIndex}${"内容".repeat(220)}`,
        evidence: [`证据${chapterIndex}${"摘记".repeat(100)}`],
        importance: 0.9,
        confidence: 0.85
      }]
    });
  }

  const previousFetch = global.fetch;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (!formatName.startsWith("custom_field_")) {
      throw new Error(`Unexpected format: ${formatName}`);
    }
    const fieldName = formatName.replace(/^custom_field_/, "");
    if (fieldName === "items") {
      return {
        ok: true,
        json: async () => ({
          id: `resp_generic_merge_${formatName}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            items: [
              { item_name: "笼中雀", type: "飞剑", summary: "本命飞剑设定 A" },
              { item_name: "井中月", type: "飞剑", summary: "本命飞剑设定 B" }
            ]
          }) }] }]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_generic_merge_${formatName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: "ok" }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: "book-generic-array-merge",
      start_chapter: 1,
      end_chapter: factCount,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出所有飞剑。",
          "{",
          "  \"items\": [],",
          "  \"notes\": \"\"",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(result.finalResult.items.map((item) => item.item_name).sort(), ["井中月", "笼中雀"]);
  } finally {
    global.fetch = previousFetch;
  }
});

test("JSON array item field declarations are not split as top-level scalar fields", async () => {
  const factCount = 3;
  for (let chapterIndex = 1; chapterIndex <= factCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-json-array-item-fields",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata("book-json-array-item-fields", chapterIndex);
    await db.saveL2ChapterFacts({
      bookId: "book-json-array-item-fields",
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: chapterIndex === 1 ? "笼中雀" : "井中月",
        tags: ["飞剑"],
        related_entities: ["陈平安"],
        fact_type: "sword_item",
        fact: `飞剑资料事实${chapterIndex}`,
        evidence: [`证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.85
      }]
    });
  }

  const previousFetch = global.fetch;
  const formatNames = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    formatNames.push(formatName);
    assert.equal(formatName, "custom_final_analysis");
    assert.equal(body.text.format.schema.properties.items.type, "array");
    assert.equal(body.text.format.schema.properties.items.items.properties.owner.type, "string");
    assert.equal(body.input[0].content[0].text.includes("飞剑资料事实"), true);
    return {
      ok: true,
      json: async () => ({
        id: "resp_json_array_item_fields",
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          items: [
            {
              name: "笼中雀",
              owner: "陈平安",
              ability: "不详",
              appearance: "不详",
              reliability: "确定事实"
            }
          ]
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      name: "飞剑合集",
      analysis_mode: "fast_index",
      book_id: "book-json-array-item-fields",
      start_chapter: 1,
      end_chapter: factCount,
      prompt: {
        summary_prompt: [
          "针对全书中出现的飞剑进行聚合分析。",
          "输出格式使用紧凑 JSON 数组，每个对象字段为：name、owner、ability、appearance、reliability。",
          "最终只输出 JSON，不附加解释。"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.deepEqual(formatNames, ["custom_final_analysis"]);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(Array.isArray(result.finalResult), true);
    assert.equal(result.finalResult[0].name, "笼中雀");
    assert.equal(result.summaryParts.some((part) => part.part_key.startsWith("json.name.")), false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("evidence packet ranking keeps target subject first under budget", async () => {
  const bookId = "book-evidence-packet-ranking";
  for (let chapterIndex = 1; chapterIndex <= 18; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    const isTarget = chapterIndex === 18;
    await db.saveL2ChapterFacts({
      bookId,
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "character",
        entity: isTarget ? "云筝" : `噪音角色${chapterIndex}`,
        tags: isTarget ? ["云筝", "外貌"] : ["背景"],
        related_entities: [],
        fact_type: isTarget ? "appearance" : "background",
        fact: isTarget ? "云筝具有高价值目标外貌事实。" : `噪音角色${chapterIndex}背景事实${"冗余".repeat(160)}`,
        evidence: [isTarget ? "云筝外貌证据" : `噪音证据${chapterIndex}`],
        importance: isTarget ? 0.95 : 0.2,
        confidence: isTarget ? 0.95 : 0.5
      }]
    });
  }

  const previousFetch = global.fetch;
  let firstCharacterPacket = null;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (!formatName.startsWith("custom_field_")) {
      throw new Error(`Unexpected format: ${formatName}`);
    }
    const fieldName = formatName.replace(/^custom_field_/, "");
    const material = extractEvidenceMaterial(body.input[0].content[0].text);
    if (fieldName === "characters" && !firstCharacterPacket) {
      firstCharacterPacket = material.evidence_packets[0];
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_ranked_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ [fieldName]: fieldName === "characters" ? [{ name: "云筝" }] : ["已处理"] }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "balanced",
      source_review_budget: 0,
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 18,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出，重点分析云筝的人物外貌。",
          "{",
          "  \"characters\": [],",
          "  \"notes\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(firstCharacterPacket.subject, "云筝");
    assert.equal(firstCharacterPacket.content.includes("高价值目标外貌事实"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("single target object field stays within budget even without evidence packets", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-empty-target-budget",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });

  const previousFetch = global.fetch;
  const capturedInputs = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    assert.equal(formatName.startsWith("custom_field_"), true);
    const text = body.input[0].content[0].text;
    capturedInputs.push(text);
    assert.equal(text.length <= 28_000, true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    return {
      ok: true,
      json: async () => ({
        id: `resp_empty_target_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword"
            ? { name: "初一", core_profile: "信息不足", evidence_refs: [] }
            : "信息不足"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: "book-empty-target-budget",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "要求：仅依据已召回事实，不确定处写信息不足。",
          "额外说明：",
          "为了复现真实长模板，这里有很多写作要求。".repeat(180),
          "{",
          "  \"book_id\": \"book-empty-target-budget\",",
          "  \"target_item\": \"初一\",",
          "  \"sword\": {",
          "    \"name\": \"初一\",",
          "    \"core_profile\": \"140-220字。概括核心定位。\",",
          "    \"appearance\": { \"before_refine\": \"说明\", \"after_refine\": \"说明\", \"stage_changes\": [] },",
          "    \"abilities\": { \"mechanism\": \"说明\", \"combat_records\": [], \"limits\": [] },",
          "    \"evidence_refs\": []",
          "  }",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(capturedInputs.some((text) => text.includes("当前字段 Schema JSON：")), false);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.sourceTraceSummary.target_subject, "初一");
    assert.equal(result.sourceTrace.some((trace) => trace.field_name === "sword"), true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("object field merge keeps prior facts when later batch only has placeholders", async () => {
  const bookId = "book-object-placeholder-merge";
  for (let chapterIndex = 1; chapterIndex <= 96; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: "初一",
        tags: ["飞剑"],
        related_entities: ["陈平安"],
        fact_type: "appearance",
        fact: `初一占位覆盖测试事实${chapterIndex}：${"有效事实材料。".repeat(180)}`,
        evidence: [`初一占位覆盖证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let swordBatchCalls = 0;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    assert.equal(formatName.startsWith("custom_field_"), true);
    if (formatName === "custom_field_merge_sword") {
      return {
        ok: true,
        json: async () => ({
          id: "resp_object_placeholder_merge_polish",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            sword: {
              name: "初一",
              core_profile: "厚核心定位",
              appearance: { after_refine: "白虹外形" },
              origin: { text: "早期来源" },
              classic_records: [{ summary: "记录一" }]
            }
          }) }] }]
        })
      };
    }
    const fieldName = formatName.replace(/^custom_field_/, "");
    if (fieldName === "sword") swordBatchCalls += 1;
    const swordValue = swordBatchCalls === 1
      ? {
        name: "初一",
        core_profile: "厚核心定位",
        appearance: { after_refine: "白虹外形" },
        origin: { text: "早期来源" },
        classic_records: [{ summary: "记录一" }]
      }
      : {
        name: "初一",
        core_profile: "信息不足",
        appearance: { after_refine: "信息不足" },
        origin: { text: "信息不足" },
        classic_records: []
      };
    return {
      ok: true,
      json: async () => ({
        id: `resp_object_placeholder_merge_${fieldName}_${swordBatchCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword" ? swordValue : "ok"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 96,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "{",
          "  \"target_item\": \"初一\",",
          "  \"sword\": {",
          "    \"name\": \"初一\",",
          "    \"core_profile\": \"\",",
          "    \"appearance\": { \"after_refine\": \"\" },",
          "    \"origin\": { \"text\": \"\" },",
          "    \"classic_records\": []",
          "  }",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(swordBatchCalls > 1, true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.sword.core_profile, "厚核心定位");
    assert.equal(result.finalResult.sword.appearance.after_refine, "白虹外形");
    assert.equal(result.finalResult.sword.origin.text, "早期来源");
    assert.equal(result.finalResult.sword.classic_records.length, 1);
  } finally {
    global.fetch = previousFetch;
  }
});

test("single target dossier prioritizes target item facts over other swords", async () => {
  const bookId = "book-target-dossier";
  for (let chapterIndex = 1; chapterIndex <= 6; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    const isTarget = chapterIndex >= 5;
    await db.saveL2ChapterFacts({
      bookId,
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: isTarget ? "初一" : `其他飞剑${chapterIndex}`,
        tags: ["飞剑"],
        related_entities: isTarget ? ["陈平安"] : [],
        fact_type: isTarget ? "ability" : "appearance",
        fact: isTarget ? `初一目标事实${chapterIndex}` : `其他飞剑噪音事实${chapterIndex}${"冗余".repeat(80)}`,
        evidence: [isTarget ? `初一证据${chapterIndex}` : `其他飞剑证据${chapterIndex}`],
        importance: isTarget ? 0.95 : 0.9,
        confidence: isTarget ? 0.95 : 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let swordMaterial = null;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const fieldName = String(body.text?.format?.name || "").replace(/^custom_field_/, "");
    const material = extractEvidenceMaterial(body.input[0].content[0].text);
    if (fieldName === "sword" && !swordMaterial) swordMaterial = material;
    return {
      ok: true,
      json: async () => ({
        id: `resp_target_dossier_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword"
            ? { name: "初一", core_profile: "初一目标事实5；初一目标事实6", evidence_refs: [] }
            : "ok"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 6,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "{",
          "  \"target_item\": \"初一\",",
          "  \"sword\": { \"name\": \"初一\", \"core_profile\": \"\", \"evidence_refs\": [] }",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(swordMaterial.target_subject, "初一");
    assert.equal(swordMaterial.evidence_packets.every((packet) => packet.subject === "初一"), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.target_subject, "初一");
    assert.equal(result.source_stats.target_recalled_facts, 2);
    assert.equal(result.sourceTraceSummary.target_subject, "初一");
  } finally {
    global.fetch = previousFetch;
  }
});

test("multi-batch target object merge preserves useful nested fields and rejects thin model merge", async () => {
  const bookId = "book-target-object-merge";
  for (let chapterIndex = 1; chapterIndex <= 96; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId,
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章原文`
    });
    const chapter = db.getChapterMetadata(bookId, chapterIndex);
    await db.saveL2ChapterFacts({
      bookId,
      chapterIndex,
      status: "completed",
      sourceHmac: chapter.content_hmac,
      model: "gpt-5.5",
      promptHash: "l2-v1-typed-facts",
      schemaVersion: "l2-facts-v1",
      facts: [{
        category: "item",
        entity: "初一",
        tags: ["飞剑", "初一"],
        related_entities: ["陈平安"],
        fact_type: chapterIndex <= 12 ? "appearance" : chapterIndex <= 24 ? "ability" : "record",
        fact: `初一分块合并事实${chapterIndex}：${"用于撑开证据包预算的忠实事实材料。".repeat(90)}`,
        evidence: [`初一证据${chapterIndex}`],
        importance: 0.9,
        confidence: 0.9
      }]
    });
  }

  const previousFetch = global.fetch;
  let swordBatchCalls = 0;
  let mergeInput = "";
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (formatName === "custom_field_merge_sword") {
      mergeInput = body.input[0].content[0].text;
      assert.equal(mergeInput.length <= 28_000, true);
      assert.equal(mergeInput.includes("证据包素材 JSON："), false);
      assert.equal(mergeInput.includes("分块结果 JSON："), true);
      return {
        ok: true,
        json: async () => ({
          id: "resp_target_object_merge_polish",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            sword: {
              name: "初一",
              core_profile: "信息不足",
              appearance: { after_refine: "信息不足" },
              origin: { text: "信息不足" },
              classic_records: []
            }
          }) }] }]
        })
      };
    }
    assert.equal(formatName.startsWith("custom_field_"), true);
    const fieldName = formatName.replace(/^custom_field_/, "");
    if (fieldName === "sword") swordBatchCalls += 1;
    const swordValue = swordBatchCalls === 1
      ? {
        name: "初一",
        core_profile: "初一是陈平安飞剑体系中极具辨识度的一把本命飞剑，早期以纤细白虹般的形貌与锋锐气质形成记忆点。",
        appearance: {
          after_refine: "炼化后的初一如小小白虹，剑身纤细却锋芒毕露。",
          field_evidence_refs: ["batch1-appearance"]
        },
        origin: {
          text: "初一与陈平安早期飞剑谱系相关，是后续战斗和剑修身份展开的重要素材。",
          field_evidence_refs: ["batch1-origin"]
        },
        classic_records: [{ chapter: 1, summary: "初一以白虹姿态参与早期战斗。", evidence_refs: ["batch1-record"] }]
      }
      : swordBatchCalls === 2
        ? {
          name: "初一",
          core_profile: "信息不足",
          appearance: { after_refine: "信息不足" },
          core_abilities: {
            text: "初一擅长高速突袭和近身牵制，常与陈平安的战斗节奏形成配合。",
            field_evidence_refs: ["batch2-ability"]
          },
          traits: {
            text: "初一的消费价值在于形象明确、出场辨识度高，并能串联陈平安剑修成长线。",
            field_evidence_refs: ["batch2-trait"]
          }
        }
        : {
          name: "初一",
          core_profile: "信息不足",
          appearance: { after_refine: "信息不足" },
          origin: { text: "信息不足" },
          classic_records: []
        };
    return {
      ok: true,
      json: async () => ({
        id: `resp_target_object_merge_${fieldName}_${swordBatchCalls}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword" ? swordValue : "ok"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: bookId,
      start_chapter: 1,
      end_chapter: 96,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "要求：忠实原文；不同分块中的有效信息都要保留，不能用信息不足覆盖已有事实。",
          "{",
          "  \"target_item\": \"初一\",",
          "  \"sword\": {",
          "    \"name\": \"初一\",",
          "    \"core_profile\": \"\",",
          "    \"appearance\": { \"after_refine\": \"\", \"field_evidence_refs\": [] },",
          "    \"origin\": { \"text\": \"\", \"field_evidence_refs\": [] },",
          "    \"traits\": { \"text\": \"\", \"field_evidence_refs\": [] },",
          "    \"core_abilities\": { \"text\": \"\", \"field_evidence_refs\": [] },",
          "    \"classic_records\": []",
          "  }",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(swordBatchCalls > 1, true);
    assert.equal(mergeInput.includes("递归合并候选 JSON："), true);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.sword.name, "初一");
    assert.equal(result.finalResult.sword.core_profile.includes("极具辨识度"), true);
    assert.equal(result.finalResult.sword.appearance.after_refine.includes("小小白虹"), true);
    assert.equal(result.finalResult.sword.origin.text.includes("早期飞剑谱系"), true);
    assert.equal(result.finalResult.sword.traits.text.includes("消费价值"), true);
    assert.equal(result.finalResult.sword.core_abilities.text.includes("高速突袭"), true);
    assert.equal(result.finalResult.sword.classic_records.length, 1);
    const mergeTrace = result.sourceTrace.find((trace) => trace.part_key === "json.sword.merge");
    assert.equal(mergeTrace.field_merge_mode, "model_polish");
    assert.equal(mergeTrace.field_merge_batch_count > 1, true);
    assert.equal(mergeTrace.field_merge_model_used, false);
    assert.equal(mergeTrace.field_merge_fallback_reason, "model_merge_less_useful");
    assert.equal(mergeTrace.merged_value_chars > 0, true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("single target recall falls back when specialized facts are stored as other category", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-target-category-fallback",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章原文"
  });
  const chapter = db.getChapterMetadata("book-target-category-fallback", 1);
  db.saveL1ChapterIndex({
    bookId: "book-target-category-fallback",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l1-route-v1",
    value: {
      route_schema_version: "l1-route-v1",
      route_entities: [{ name: "初一", type: "item", aliases: [], role: "目标飞剑", note: "飞剑事实" }],
      route_keywords: ["初一", "飞剑"],
      signals: [{ category: "item", strength: 0.9, entities: ["初一"], keywords: ["飞剑"], reason: "目标飞剑" }],
      category_scores: { item: 0.9, event: 0.3 }
    }
  });
  await db.saveL2ChapterFacts({
    bookId: "book-target-category-fallback",
    indexGroupKey: "sword-special",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "other",
      entity: "",
      tags: ["剑类", "飞剑", "初一"],
      related_entities: ["陈平安"],
      fact_type: "appearance",
      fact: "飞剑初一外形如一条小小的白虹，剑身纤细而锋芒毕露。",
      evidence: [],
      importance: 0.95,
      confidence: 0.95
    }]
  });
  db.createBookIndexGroup("book-target-category-fallback", {
    group_key: "sword-special",
    name: "飞剑专项",
    l2_index_prompt: "飞剑专项事实"
  });

  const previousFetch = global.fetch;
  let swordMaterial = null;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const fieldName = String(body.text?.format?.name || "").replace(/^custom_field_/, "");
    const material = extractEvidenceMaterial(body.input[0].content[0].text);
    if (fieldName === "sword") swordMaterial = material;
    return {
      ok: true,
      json: async () => ({
        id: `resp_target_category_fallback_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword"
            ? { name: "初一", core_profile: "飞剑初一外形如一条小小的白虹。", evidence_refs: [] }
            : "ok"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: "book-target-category-fallback",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "要求：武器、物品、事件相关事实都可用于设定集。",
          "{",
          "  \"target_item\": \"初一\",",
          "  \"sword\": { \"name\": \"初一\", \"core_profile\": \"\", \"evidence_refs\": [] }",
          "}"
        ].join("\n"),
        index_group_keys: ["sword-special"]
      }
    });
    await waitForTask(analysis);
    assert.equal(swordMaterial.target_subject, "初一");
    assert.equal(swordMaterial.evidence_packets.length, 1);
    assert.equal(swordMaterial.evidence_packets[0].subject, "初一");
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.source_stats.l1_route_enabled, true);
    assert.equal(result.source_stats.target_recalled_facts, 1);
    assert.equal(result.source_stats.category_filter_fallback_used, true);
  } finally {
    global.fetch = previousFetch;
  }
});

test("single target trace exposes field material diagnostics", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-target-trace",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章原文"
  });
  const chapter = db.getChapterMetadata("book-target-trace", 1);
  await db.saveL2ChapterFacts({
    bookId: "book-target-trace",
    chapterIndex: 1,
    status: "completed",
    sourceHmac: chapter.content_hmac,
    model: "gpt-5.5",
    promptHash: "l2-v1-typed-facts",
    schemaVersion: "l2-facts-v1",
    facts: [{
      category: "item",
      entity: "初一",
      tags: ["飞剑"],
      related_entities: ["陈平安"],
      fact_type: "origin",
      fact: "初一是陈平安相关飞剑事实。",
      evidence: ["初一证据"],
      importance: 0.9,
      confidence: 0.9
    }]
  });

  const previousFetch = global.fetch;
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const fieldName = String(body.text?.format?.name || "").replace(/^custom_field_/, "");
    return {
      ok: true,
      json: async () => ({
        id: `resp_target_trace_${fieldName}`,
        output: [{ content: [{ type: "output_text", text: JSON.stringify({
          [fieldName]: fieldName === "sword"
            ? { name: "初一", core_profile: "初一是陈平安相关飞剑事实。", evidence_refs: [] }
            : "ok"
        }) }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "fast_index",
      source_review_budget: 0,
      book_id: "book-target-trace",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: [
          "输出《剑来》中“初一”的设定集 JSON。",
          "{",
          "  \"target_item\": \"初一\",",
          "  \"sword\": { \"name\": \"初一\", \"core_profile\": \"\", \"evidence_refs\": [] }",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    const swordTrace = result.sourceTrace.find((trace) => trace.field_name === "sword");
    assert.equal(swordTrace.target_subject, "初一");
    assert.equal(swordTrace.target_evidence_count, 1);
    assert.equal(typeof swordTrace.prompt_overhead_chars, "number");
    assert.equal(typeof swordTrace.material_chars, "number");
    assert.equal(swordTrace.field_material_mode, "target_dossier");
  } finally {
    global.fetch = previousFetch;
  }
});

test("stores plain text final analysis result when summary is not JSON", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-text-result",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });

  const previousFetch = global.fetch;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    const isSummary = !formatName;
    const outputValue = isSummary
      ? "这是纯文本最终汇总"
      : JSON.stringify({
        chapter_index: 1,
        chapter_title: "第一章",
        summary: "章节摘要",
        key_points: [],
        evidence_notes: []
      });
    return {
      ok: true,
      json: async () => ({
        id: isSummary ? "resp_text_summary" : "resp_chapter",
        output: [{ content: [{ type: "output_text", text: outputValue }] }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "纯文本结果",
      book_id: "book-text-result",
      start_chapter: 1,
      end_chapter: 1,
      prompt: {
        summary_prompt: "请直接输出一段中文结论，不要 JSON。"
      }
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult, "这是纯文本最终汇总");
  } finally {
    global.fetch = previousFetch;
  }
});

test("chapter analysis repairs invalid JSON before marking chapter failed", async () => {
  await db.saveEncryptedChapter({
    bookId: "book-chapter-json-repair",
    chapterIndex: 1,
    title: "第一章",
    content: "第一章正文"
  });

  const previousFetch = global.fetch;
  const formatNames = [];
  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    formatNames.push(formatName);
    if (formatName === "chapter_result") {
      return {
        ok: true,
        json: async () => ({
          id: "resp_chapter_broken",
          output: [{ content: [{ type: "output_text", text: "{\"chapter_index\":1,\"chapter_title\":\"第一章\",\"summary\":\"半截\"" }] }]
        })
      };
    }
    if (formatName === "chapter_result_repair") {
      return {
        ok: true,
        json: async () => ({
          id: "resp_chapter_repair",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({
            chapter_index: 1,
            chapter_title: "第一章",
            summary: "修复后的章节摘要",
            key_points: [],
            evidence_notes: []
          }) }] }]
        })
      };
    }
    if (formatName === "final_analysis") {
      return {
        ok: true,
        json: async () => ({
          id: "resp_repaired_final",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
        })
      };
    }
    throw new Error(`Unexpected format: ${formatName}`);
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "章节 JSON 修复",
      book_id: "book-chapter-json-repair",
      start_chapter: 1,
      end_chapter: 1
    });
    await waitForTask(analysis);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "完成");
    assert.equal(result.chapterResults.length, 1);
    assert.equal(formatNames.includes("chapter_result_repair"), true);
    assert.equal(result.failedChapterIndexes.length, 0);
  } finally {
    global.fetch = previousFetch;
  }
});

test("exposes partial analysis results and resumes by skipping completed chapters", async () => {
  for (const chapterIndex of [1, 2, 3]) {
    await db.saveEncryptedChapter({
      bookId: "book-resume",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  const requestedChapters = [];
  let failChapterTwo = true;
  let summaryCalls = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (formatName === "final_analysis") {
      summaryCalls += 1;
      if (failChapterTwo) {
        throw new Error("summary interrupted");
      }
      assert.equal(body.max_output_tokens > 0, true);
      return {
        ok: true,
        json: async () => ({
          id: `resp_resume_summary_${summaryCalls}`,
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "续跑汇总", summary: "完成", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    assert.equal(formatName, "chapter_result");
    const text = body.input[0].content[0].text;
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    requestedChapters.push(chapterIndex);
    if (chapterIndex === 2 && failChapterTwo) {
      return {
        ok: true,
        json: async () => ({
          id: "resp_bad_json",
          output: [{ content: [{ type: "output_text", text: "" }] }]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({
        id: `resp_resume_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要`,
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "断点续跑",
      book_id: "book-resume",
      start_chapter: 1,
      end_chapter: 3
    });
    await assert.rejects(() => waitForTask(analysis), /summary interrupted/);

    assert.equal(analysis.status, "failed");
    assert.deepEqual(requestedChapters, [1, 2, 3]);
    let partial = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(partial.finalResult, null);
    assert.equal(partial.chapterResults.length, 2);
    assert.deepEqual(partial.failedChapterIndexes, [2]);
    assert.equal(partial.canResume, true);

    failChapterTwo = false;
    const resumed = workflows.resumeAnalysisRunTask(analysis.id);
    await waitForTask(resumed);

    assert.equal(resumed.status, "completed");
    assert.deepEqual(requestedChapters, [1, 2, 3, 2]);
    assert.equal(resumed.progress.skipped, 2);
    partial = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(partial.finalResult.summary, "完成");
    assert.equal(partial.chapterResults.length, 3);
    assert.equal(partial.canResume, false);
  } finally {
    global.fetch = previousFetch;
  }
});

test("resumes summary failure without rerunning completed chapters", async () => {
  for (const chapterIndex of [1, 2]) {
    await db.saveEncryptedChapter({
      bookId: "book-summary-resume",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  const requestedChapters = [];
  let failSummary = true;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const formatName = body.text?.format?.name || "";
    if (formatName === "final_analysis") {
      if (failSummary) {
        throw new Error("summary network fail");
      }
      assert.equal(body.max_output_tokens > 0, true);
      return {
        ok: true,
        json: async () => ({
          id: "resp_summary_resume_ok",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "汇总", summary: "续跑成功", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    assert.equal(formatName, "chapter_result");
    const text = body.input[0].content[0].text;
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    requestedChapters.push(chapterIndex);
    return {
      ok: true,
      json: async () => ({
        id: `resp_summary_resume_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要`,
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "汇总失败续跑",
      book_id: "book-summary-resume",
      start_chapter: 1,
      end_chapter: 2
    });
    await assert.rejects(() => waitForTask(analysis), /summary network fail/);
    const partial = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(partial.chapterResults.length, 2);
    assert.equal(partial.finalResult, null);

    failSummary = false;
    const resumed = workflows.resumeAnalysisRunTask(analysis.id);
    await waitForTask(resumed);

    assert.deepEqual(requestedChapters, [1, 2]);
    assert.equal(resumed.progress.skipped, 2);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "续跑成功");
  } finally {
    global.fetch = previousFetch;
  }
});

test("analysis chapter reuse requires matching execution signature", async () => {
  for (const chapterIndex of [1, 2]) {
    await db.saveEncryptedChapter({
      bookId: "book-analysis-chapter-signature",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  const previousProvider = appConfig.config.indexing.analysisProvider;
  const previousChapterVersion = appConfig.config.dify.analysisChapterWorkflowVersion;
  const previousSummaryVersion = appConfig.config.dify.analysisSummaryWorkflowVersion;
  let chapterWorkflowCalls = 0;
  let failSummary = true;

  global.fetch = async (url, request = {}) => {
    if (String(url).includes("/parameters")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ user_input_form: [] })
      };
    }
    if (!String(url).includes("/workflows/run")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body || "{}");
    const auth = String(request.headers?.Authorization || "");
    if (auth.includes("app-analysis-chapter-test")) {
      chapterWorkflowCalls += 1;
      const chapterIndex = Number(body.inputs?.chapter_index || 1);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: {
            outputs: {
              result: JSON.stringify({
                chapter_index: chapterIndex,
                chapter_title: `第${chapterIndex}章`,
                summary: `章节${chapterIndex}摘要-${appConfig.config.dify.analysisChapterWorkflowVersion}`,
                key_points: [],
                evidence_notes: []
              })
            }
          }
        })
      };
    }
    if (failSummary) {
      throw new Error("summary interrupted");
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        data: { outputs: { result: JSON.stringify({ summary: "续跑完成" }) } }
      })
    };
  };

  try {
    appConfig.config.indexing.analysisProvider = "dify";
    appConfig.config.dify.analysisChapterWorkflowVersion = "v1";
    appConfig.config.dify.analysisSummaryWorkflowVersion = "v1";
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "逐章签名续跑",
      book_id: "book-analysis-chapter-signature",
      start_chapter: 1,
      end_chapter: 2
    });
    await assert.rejects(() => waitForTask(analysis), /summary interrupted/);
    assert.equal(chapterWorkflowCalls, 2);

    failSummary = false;
    appConfig.config.dify.analysisChapterWorkflowVersion = "v2";
    const resumed = workflows.resumeAnalysisRunTask(analysis.id);
    await waitForTask(resumed);

    assert.equal(resumed.status, "completed");
    assert.equal(resumed.progress.skipped, 0);
    assert.equal(resumed.progress.completed, 3);
    assert.equal(chapterWorkflowCalls, 4);
  } finally {
    global.fetch = previousFetch;
    appConfig.config.indexing.analysisProvider = previousProvider;
    appConfig.config.dify.analysisChapterWorkflowVersion = previousChapterVersion;
    appConfig.config.dify.analysisSummaryWorkflowVersion = previousSummaryVersion;
  }
});

test("compresses large summary inputs before final analysis", async () => {
  const chapterCount = 90;
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-large-summary",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;
  let largestSummaryInput = 0;
  let finalSummaryUsedSchema = false;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";
    if (formatName === "final_analysis") {
      finalSummaryUsedSchema = true;
      largestSummaryInput = Math.max(largestSummaryInput, text.length);
      if (text.includes("证据包素材 JSON")) {
        finalSummaryCalls += 1;
        assert.match(text, /"chapter_index":1/);
        assert.match(text, /"chapter_index":90/);
        assert.equal(body.max_output_tokens > 0, true);
        return {
          ok: true,
          json: async () => ({
            id: "resp_large_final",
            output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "大汇总", summary: "压缩后完成", items: [], failed_chapters: [] }) }] }]
          })
        };
      }
      throw new Error("Large summary should use compression before final summary");
    }

    if (!formatName) {
      throw new Error("JSON summary tasks should use final_analysis schema");
    }

    if (formatName === "summary_compression") {
      throw new Error("Large summary should use local compaction instead of OpenAI compression");
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_large_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要${"长摘要".repeat(140)}`,
              key_points: [`关键点${chapterIndex}${"内容".repeat(120)}`],
              evidence_notes: [`证据${chapterIndex}${"线索".repeat(120)}`]
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "大输入汇总",
      book_id: "book-large-summary",
      start_chapter: 1,
      end_chapter: chapterCount
    });
    await waitForTask(analysis);
    assert.equal(analysis.status, "completed");
    assert.equal(finalSummaryCalls, 1);
    assert.equal(finalSummaryUsedSchema, true);
    assert.ok(largestSummaryInput < 30_000);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "压缩后完成");
  } finally {
    global.fetch = previousFetch;
  }
});

test("keeps custom non-JSON summary format when compacting large inputs", async () => {
  const chapterCount = 90;
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-large-text-summary",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;
  let largestSummaryInput = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";

    if (!formatName && text.includes("证据包素材 JSON")) {
      finalSummaryCalls += 1;
      largestSummaryInput = Math.max(largestSummaryInput, text.length);
      assert.equal(Object.hasOwn(body, "text"), false);
      assert.equal(body.max_output_tokens > 0, true);
      return {
        ok: true,
        json: async () => ({
          id: "resp_large_text_final",
          output: [{ content: [{ type: "output_text", text: "## 角色定位\n- 按用户格式输出" }] }]
        })
      };
    }

    if (formatName === "final_analysis" || formatName === "summary_compression") {
      throw new Error("Custom non-JSON summary should not use final_analysis schema or model compression");
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_large_text_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要${"长摘要".repeat(140)}`,
              key_points: [`关键点${chapterIndex}${"内容".repeat(120)}`],
              evidence_notes: [`证据${chapterIndex}${"线索".repeat(120)}`]
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "大输入文本汇总",
      book_id: "book-large-text-summary",
      start_chapter: 1,
      end_chapter: chapterCount,
      prompt: {
        summary_prompt: "请按照我指定的 Markdown 格式输出，保留标题和列表，不要输出 JSON。"
      }
    });
    await waitForTask(analysis);
    assert.equal(analysis.status, "completed");
    assert.equal(finalSummaryCalls, 1);
    assert.ok(largestSummaryInput < 30_000);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult, "## 角色定位\n- 按用户格式输出");
  } finally {
    global.fetch = previousFetch;
  }
});

test("keeps custom JSON prompt shape instead of forcing default final schema", async () => {
  for (let chapterIndex = 1; chapterIndex <= 3; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-custom-json-summary",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";

    if (formatName === "custom_final_analysis") {
      finalSummaryCalls += 1;
      assert.equal(body.max_output_tokens > 0, true);
      assert.equal(body.text.format.strict, false);
      assert.equal(body.text.format.schema.properties.roles.type, "array");
      return {
        ok: true,
        json: async () => ({
          id: "resp_custom_json_final",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ roles: [{ name: "陈平安", chapters: [1, 2, 3] }], note: "按自定义 JSON 输出" }) }] }]
        })
      };
    }

    if (formatName === "final_analysis") {
      throw new Error("Custom JSON prompt should not be forced into final_analysis schema");
    }

    if (!formatName && !text.includes("章节编号：")) {
      throw new Error("Custom JSON prompt should use schema derived from prompt template");
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_custom_json_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要`,
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "自定义 JSON 汇总",
      book_id: "book-custom-json-summary",
      start_chapter: 1,
      end_chapter: 3,
      prompt: {
        summary_prompt: "请用 JSON 输出，格式为 {\"roles\":[{\"name\":\"\",\"chapters\":[]}],\"note\":\"\"}。不要套用其他字段。"
      }
    });
    await waitForTask(analysis);
    assert.equal(finalSummaryCalls, 1);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(Object.keys(result.finalResult).sort(), ["note", "roles"]);
    assert.equal(result.finalResult.roles[0].name, "陈平安");
  } finally {
    global.fetch = previousFetch;
  }
});

test("derives final schema from large custom JSON prompt template", async () => {
  const chapterCount = 90;
  const finalFieldValues = {
    major_characters: [{ name: "陈平安", chapters: [1, 2, 3] }],
    world_rules: ["规矩一"],
    major_relationships: [],
    major_locations: [],
    major_forces: [],
    cultivation_system: [],
    important_items: [],
    major_events: [],
    major_foreshadowing: [],
    core_themes: [],
    visual_assets: [],
    ip_assets: [],
    tone_and_style: { overall: "克制" },
    corrected_understanding: []
  };
  const finalFieldNames = Object.keys(finalFieldValues);
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-large-custom-json-template",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;
  let largestSummaryInput = 0;
  const generatedFields = [];

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";

    if (formatName.startsWith("custom_field_")) {
      finalSummaryCalls += 1;
      largestSummaryInput = Math.max(largestSummaryInput, text.length);
      assert.equal(body.text.format.strict, false);
      const fieldName = formatName.replace(/^custom_field_/, "");
      generatedFields.push(fieldName);
      assert.ok(finalFieldNames.includes(fieldName));
      assert.match(text, new RegExp(`当前只生成最终 JSON 的一个顶层字段：${fieldName}`));
      assert.deepEqual(Object.keys(body.text.format.schema.properties), [fieldName]);
      assert.equal(body.max_output_tokens > 0, true);
      return {
        ok: true,
        json: async () => ({
          id: `resp_large_custom_template_${fieldName}`,
          output: [{
            content: [{
              type: "output_text",
              text: JSON.stringify({ [fieldName]: finalFieldValues[fieldName] })
            }]
          }]
        })
      };
    }

    if (formatName === "custom_final_analysis" || formatName === "final_analysis" || formatName === "summary_compression") {
      throw new Error("Large custom JSON template should use per-field derived schema, not one large final schema or model compression");
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_large_custom_template_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要${"长摘要".repeat(140)}`,
              key_points: [`关键点${chapterIndex}${"内容".repeat(120)}`],
              evidence_notes: [`证据${chapterIndex}${"线索".repeat(120)}`]
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "大输入自定义 JSON 模板",
      book_id: "book-large-custom-json-template",
      start_chapter: 1,
      end_chapter: chapterCount,
      prompt: {
        summary_prompt: [
          "请用 JSON 输出，严格使用下面模板字段。",
          "{",
          "  \"major_characters\": [],",
          "  \"world_rules\": [],",
          "  \"major_relationships\": [],",
          "  \"major_locations\": [],",
          "  \"major_forces\": [],",
          "  \"cultivation_system\": [],",
          "  \"important_items\": [],",
          "  \"major_events\": [],",
          "  \"major_foreshadowing\": [],",
          "  \"core_themes\": [],",
          "  \"visual_assets\": [],",
          "  \"ip_assets\": [],",
          "  \"tone_and_style\": {},",
          "  \"corrected_understanding\": []",
          "}"
        ].join("\n")
      }
    });
    await waitForTask(analysis);
    assert.equal(finalSummaryCalls, finalFieldNames.length);
    assert.deepEqual(generatedFields.sort(), finalFieldNames.sort());
    assert.ok(largestSummaryInput < 30_000);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.deepEqual(Object.keys(result.finalResult).sort(), [
      "core_themes",
      "corrected_understanding",
      "cultivation_system",
      "important_items",
      "ip_assets",
      "major_characters",
      "major_events",
      "major_forces",
      "major_foreshadowing",
      "major_locations",
      "major_relationships",
      "tone_and_style",
      "visual_assets",
      "world_rules"
    ]);
    assert.equal(result.finalResult.major_characters[0].name, "陈平安");
  } finally {
    global.fetch = previousFetch;
  }
});

test("retries transient compacted final summary failures", async () => {
  const chapterCount = 90;
  for (let chapterIndex = 1; chapterIndex <= chapterCount; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-large-summary-retry",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";

    if (formatName === "summary_compression") {
      throw new Error("Large summary should use local compaction instead of OpenAI compression");
    }

    if (formatName === "final_analysis") {
      finalSummaryCalls += 1;
      assert.equal(body.max_output_tokens > 0, true);
      if (finalSummaryCalls === 1) {
        throw new Error("This operation was aborted");
      }
      return {
        ok: true,
        json: async () => ({
          id: "resp_large_retry_final",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "大汇总", summary: "重试后完成", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    if (!formatName) {
      throw new Error("JSON summary tasks should use final_analysis schema");
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_large_retry_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要${"长摘要".repeat(140)}`,
              key_points: [`关键点${chapterIndex}${"内容".repeat(120)}`],
              evidence_notes: [`证据${chapterIndex}${"线索".repeat(120)}`]
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "大输入汇总重试",
      book_id: "book-large-summary-retry",
      start_chapter: 1,
      end_chapter: chapterCount
    });
    await waitForTask(analysis);
    assert.equal(analysis.status, "completed");
    assert.equal(finalSummaryCalls, 2);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult.summary, "重试后完成");
  } finally {
    global.fetch = previousFetch;
  }
});

test("rejects placeholder final summary and keeps run resumable", async () => {
  for (let chapterIndex = 1; chapterIndex <= 3; chapterIndex += 1) {
    await db.saveEncryptedChapter({
      bookId: "book-placeholder-summary",
      chapterIndex,
      title: `第${chapterIndex}章`,
      content: `第${chapterIndex}章正文`
    });
  }

  const previousFetch = global.fetch;
  let finalSummaryCalls = 0;

  global.fetch = async (url, request) => {
    if (String(url).includes("api.openai.com/v1/models")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] })
      };
    }

    if (!String(url).includes("api.openai.com/v1/responses")) {
      throw new Error(`Unexpected fetch URL: ${url}`);
    }
    const body = JSON.parse(request.body);
    const text = body.input[0].content[0].text;
    const formatName = body.text?.format?.name || "";

    if (formatName === "final_analysis") {
      finalSummaryCalls += 1;
      return {
        ok: true,
        json: async () => ({
          id: "resp_placeholder_summary",
          output: [{ content: [{ type: "output_text", text: JSON.stringify({ title: "N/A", summary: "N/A", items: [], failed_chapters: [] }) }] }]
        })
      };
    }

    assert.equal(formatName, "chapter_result");
    const chapterIndex = Number(text.match(/章节编号：(\d+)/)?.[1]);
    return {
      ok: true,
      json: async () => ({
        id: `resp_placeholder_chapter_${chapterIndex}`,
        output: [{
          content: [{
            type: "output_text",
            text: JSON.stringify({
              chapter_index: chapterIndex,
              chapter_title: `第${chapterIndex}章`,
              summary: `章节${chapterIndex}摘要`,
              key_points: [],
              evidence_notes: []
            })
          }]
        }]
      })
    };
  };

  try {
    const analysis = workflows.startAnalysisTask({
      analysis_mode: "full_text",
      name: "占位汇总",
      book_id: "book-placeholder-summary",
      start_chapter: 1,
      end_chapter: 3
    });
    await assert.rejects(() => waitForTask(analysis), /最终汇总结果疑似占位或为空/);
    assert.equal(analysis.status, "failed");
    assert.equal(finalSummaryCalls, 3);
    const result = await workflows.publicAnalysisRunWithResult(analysis.id);
    assert.equal(result.finalResult, null);
    assert.equal(result.chapterResults.length, 3);
    assert.equal(result.canResume, true);
  } finally {
    global.fetch = previousFetch;
  }
});

async function waitForTask(task) {
  await waitForTerminalTask(task);
  if (task.status === "failed") {
    throw new Error(task.error || "task failed");
  }
  return task;
}

function extractEvidenceMaterial(text) {
  const marker = "证据包素材 JSON：";
  const index = String(text || "").indexOf(marker);
  assert.notEqual(index, -1);
  return JSON.parse(String(text).slice(index + marker.length).trim());
}

function extractL2QueryFacts(text) {
  const marker = "L2 facts JSON：";
  const index = String(text || "").indexOf(marker);
  assert.notEqual(index, -1);
  return JSON.parse(String(text).slice(index + marker.length).trim());
}

async function waitForTerminalTask(task) {
  const started = Date.now();
  while (!["completed", "failed", "cancelled"].includes(task.status)) {
    if (Date.now() - started > 10000) {
      throw new Error(`Task timeout: ${task.id}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return task;
}
