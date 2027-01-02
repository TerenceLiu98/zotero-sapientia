import { assert } from "chai";
import { anchorQuote, normalizeQuote } from "../src/writes/annotation-text";

function run(str: string, x = 0, y = 100, hasEOL = false) {
  return {
    str,
    width: str.length * 5,
    height: 10,
    transform: [10, 0, 0, 10, x, y],
    hasEOL,
  };
}

describe("PDF annotation text anchors", () => {
  it("normalizes original quotes consistently for deduplication", () => {
    assert.equal(
      normalizeQuote("  “ﬁrst”\u00ad\t  ‘oﬃce’ — co-\noperate  "),
      `"first" 'office' - cooperate`,
    );
    assert.equal(
      normalizeQuote("PDF-\nJS pre-existing"),
      "PDF- JS pre-existing",
    );
  });

  it("maps composed, expanded and discarded characters back to the source", () => {
    const result = anchorQuote([run("ﬁ  “e\u0301ﬀ\u00adort”!")], {
      quote: '"éffort"',
    });
    assert.deepEqual(result, {
      charOffset: 3,
      text: "“e\u0301ﬀ\u00adort”",
      rects: [[15, 100, 60, 110]],
    });
  });

  it("joins line-end hyphenation across marked content and clips both ends", () => {
    const result = anchorQuote(
      [
        run("see pro-", 10, 200, true),
        { type: "endMarkedContent" },
        run("cess!"),
      ],
      { quote: "process" },
    );
    assert.deepEqual(result, {
      charOffset: 4,
      text: "pro-\ncess",
      rects: [
        [30, 200, 50, 210],
        [0, 100, 20, 110],
      ],
    });
    assert.throws(() =>
      anchorQuote([run("pro-"), run("cess")], { quote: "process" }),
    );
  });

  it("only relaxes punctuation spacing after all exact matches miss", () => {
    const items = [run("a , b then a,b")];
    assert.equal(anchorQuote(items, { quote: "a,b" }).charOffset, 11);
    assert.deepEqual(anchorQuote([run("a , b!")], { quote: "a,b" }), {
      charOffset: 0,
      text: "a , b",
      rects: [[0, 100, 25, 110]],
    });
    assert.throws(() => anchorQuote(items, { quote: "a, b" }), /ambiguous/i);
  });

  it("scores both context windows and rejects ties with numbered snippets", () => {
    const items = [
      run("lead term end"),
      run(".".repeat(130)),
      run("lead term here"),
    ];
    assert.equal(
      anchorQuote(items, {
        quote: "term",
        contextBefore: "lead",
        contextAfter: "here",
      }).charOffset,
      148,
    );
    assert.throws(
      () => anchorQuote(items, { quote: "term", contextBefore: "lead" }),
      /ambiguous.*contextBefore.*contextAfter.*occurrence.*1.*lead term end.*2.*lead term here/is,
    );
  });

  it("favors adjacent context when two matches share a 120-character window", () => {
    const items = [run("first hit then second hit")];
    assert.equal(
      anchorQuote(items, { quote: "hit", contextBefore: "ﬁrst" }).charOffset,
      6,
    );
    assert.equal(
      anchorQuote([run("hit one and hit two")], {
        quote: "hit",
        contextAfter: "two",
      }).charOffset,
      12,
    );
    assert.throws(
      () => anchorQuote(items, { quote: "hit", contextAfter: "wrong" }),
      /ambiguous/i,
    );
  });

  it("counts even overlapping occurrences from one and rejects invalid indices", () => {
    const items = [run("banana")];
    assert.equal(
      anchorQuote(items, { quote: "ana", occurrence: 2 }).charOffset,
      3,
    );
    for (const occurrence of [0, 1.5, 3])
      assert.throws(
        () => anchorQuote(items, { quote: "ana", occurrence }),
        /occurrence/,
      );
  });

  it("refuses fuzzy matches and empty text with actionable alternatives", () => {
    for (const quote of ["cot", "ca t", "\u00ad"])
      assert.throws(
        () => anchorQuote([run("cat")], { quote }),
        /page.*read_current_paper.*read_pdf_page_image.*rects/,
      );
    assert.throws(
      () => anchorQuote([], { quote: "scan" }),
      /read_pdf_page_image/,
    );
  });

  it("projects partial text through rotated axes with a missing height", () => {
    const item = {
      ...run("abcd"),
      height: 0,
      transform: [0, 8, -12, 0, 30, 60],
    };
    assert.deepEqual(anchorQuote([item], { quote: "bc" }).rects, [
      [18, 65, 30, 75],
    ]);
  });

  it("rejects unusable text geometry with a manual positioning hint", () => {
    const item = { ...run("text"), width: 0 };
    assert.throws(
      () => anchorQuote([item], { quote: "text" }),
      /bounds.*read_pdf_page_image.*rects/i,
    );
  });

  it("merges neighboring runs at the overlap and gap limits, preserving columns", () => {
    const items = [run("a"), run("b", 25, 105), run("c", 51), run("d", 56, 94)];
    assert.deepEqual(anchorQuote(items, { quote: "abcd" }).rects, [
      [0, 100, 30, 115],
      [51, 100, 56, 110],
      [56, 94, 61, 104],
    ]);
  });
});
