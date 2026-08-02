const CHINESE_DIGITS = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

const CHINESE_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
const HEADING_PATTERN = /^(第[0-9零〇一二两三四五六七八九十百千万]+章|楔子|序章|引子|番外|新书感言|上架感言|请假|完本感言)/;
const NUMBER_PATTERN = /^第([0-9零〇一二两三四五六七八九十百千万]+)章/;

export function chineseChapterNumber(value) {
  const text = String(value || "").trim();
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const character of text) {
    if (CHINESE_DIGITS[character] !== undefined) {
      digit = CHINESE_DIGITS[character];
      continue;
    }
    const unit = CHINESE_UNITS[character];
    if (!unit) continue;
    if (unit === 10000) {
      total = (total + (section || digit || 1)) * unit;
      section = 0;
      digit = 0;
    } else {
      section += (digit || 1) * unit;
      digit = 0;
    }
  }
  return total + section + digit;
}

function decodeChapterPayload(rawText) {
  try {
    const payload = JSON.parse(String(rawText || ""));
    return typeof payload?.content === "string" ? payload.content : String(rawText || "");
  } catch {
    return String(rawText || "");
  }
}

function stripMarkup(text) {
  return String(text || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/\r/g, "");
}

export function parseChapterMapping(rawText) {
  const body = stripMarkup(decodeChapterPayload(rawText));
  const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);
  const title = lines.find((line) => HEADING_PATTERN.test(line)) || "";
  const numberMatch = title.match(NUMBER_PATTERN);
  const chapterNumber = numberMatch ? chineseChapterNumber(numberMatch[1]) : null;
  const partMatch = title.match(/^第[0-9零〇一二两三四五六七八九十百千万]+章\s*([上下])/);
  const kind = chapterNumber === null ? "note" : partMatch ? "split" : "novel";
  return {
    chapter_number: Number.isInteger(chapterNumber) ? chapterNumber : null,
    chapter_title: title,
    chapter_part: partMatch?.[1] || "",
    chapter_kind: kind
  };
}

function isSequenceRestart(previous, current) {
  return Boolean(
    Number.isInteger(previous?.chapter_number)
      && Number.isInteger(current?.chapter_number)
      && previous.chapter_number >= 100
      && current.chapter_number <= 10
  );
}

export function buildChapterMappings(rows) {
  const mappings = [];
  let segment = 1;
  for (const row of rows || []) {
    const parsed = parseChapterMapping(row.content || row.raw_content || "");
    const previous = mappings.at(-1);
    if (isSequenceRestart(previous, parsed)) segment += 1;
    mappings.push({
      book_id: row.book_id,
      chapter_index: Number(row.chapter_index),
      ...parsed,
      chapter_segment: segment
    });
  }

  const counts = new Map();
  for (const mapping of mappings) {
    if (mapping.chapter_number === null) continue;
    const key = `${mapping.chapter_segment}:${mapping.chapter_number}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return mappings.map((mapping) => {
    const key = `${mapping.chapter_segment}:${mapping.chapter_number}`;
    const duplicate = mapping.chapter_number !== null && counts.get(key) > 1;
    return {
      ...mapping,
      chapter_kind: duplicate && mapping.chapter_kind === "novel" ? "duplicate" : mapping.chapter_kind
    };
  });
}

export function chapterDisplayLabel(mapping) {
  if (!mapping || mapping.chapter_number === null || mapping.chapter_number === undefined) {
    return mapping?.chapter_title || `来源第${mapping?.chapter_index || "?"}条`;
  }
  const segmentPrefix = Number(mapping.chapter_segment || 1) > 1 ? "后段" : "";
  const part = mapping.chapter_part ? `·${mapping.chapter_part}` : "";
  return `${segmentPrefix}第${mapping.chapter_number}章${part}`;
}

export function buildChapterAudit(mappings) {
  const rows = mappings || [];
  const numbered = rows.filter((row) => row.chapter_number !== null);
  const mismatches = numbered.filter((row) => row.chapter_index !== row.chapter_number);
  const duplicateGroups = new Map();
  for (const row of numbered) {
    const key = `${row.chapter_segment}:${row.chapter_number}`;
    const group = duplicateGroups.get(key) || [];
    group.push(row.chapter_index);
    duplicateGroups.set(key, group);
  }
  const duplicates = [...duplicateGroups.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([key, indexes]) => ({ key, chapter_indexes: indexes }));
  const restarts = rows.filter((row, index) => index > 0 && row.chapter_segment !== rows[index - 1].chapter_segment);
  const anomalies = [];
  for (let index = 1; index < numbered.length; index += 1) {
    const previous = numbered[index - 1];
    const current = numbered[index];
    if (current.chapter_number - previous.chapter_number > 1 && current.chapter_segment === previous.chapter_segment) {
      anomalies.push({ from: previous.chapter_index, to: current.chapter_index, from_number: previous.chapter_number, to_number: current.chapter_number });
    }
  }
  return {
    total: rows.length,
    numbered: numbered.length,
    mismatch_count: mismatches.length,
    mismatch_rate: rows.length ? Number((mismatches.length / rows.length).toFixed(4)) : 0,
    unnumbered: rows.length - numbered.length,
    duplicate_groups: duplicates.length,
    sequence_restarts: restarts.length,
    forward_gaps: anomalies.length,
    mismatch_rows: mismatches.slice(0, 200),
    duplicates,
    restarts,
    anomalies,
    unnumbered_rows: rows.filter((row) => row.chapter_number === null)
  };
}
