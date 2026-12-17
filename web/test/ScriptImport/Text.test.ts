import { describe, expect, test } from "vitest";
import { ScriptImporter } from "../../src/ScriptImport/index.ts";
import { LanguageDetector } from "../../src/ScriptImport/LanguageDetector.ts";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";
import { HeardWord } from "../../src/ScriptTracking/Types.ts";
import { AsyncStream } from "../../src/Support/AsyncStream.ts";
import type { RecognitionRequest, SpeechSource, TranscriptEvent } from "../../src/ScriptTracking/Types.ts";

describe("Text", () => {
  test("cleanup", () => {
    const draft = ScriptImporter.fromText("\u{FEFF}# Welcome\r\n- We\u{00a0}begin  \rhere.\n* one\n• two\n12. three\n\n\n\n# End\n清晨的风\u{200b}\n吹过树林。");
    expect(draft.body).toBe("# Welcome\nWe begin here.\none\ntwo\nthree\n\n# End\n清晨的风\n吹过树林。");
    expect(draft.title).toBe("Welcome");
    expect(new ScriptDocument(draft.body, "en").sections.map((section) => section.title)).toEqual(["Welcome", "End"]);
    expect(ScriptImporter.fromText("  \n\u{200B}\t").body).toBe("");
    expect(ScriptImporter.fromText("  \n\u{200B}\t").warnings.length).toBe(1);
    expect(ScriptImporter.fromText("Hello.\n").warnings).toEqual([]);
  });

  test("blank lines and spaces", () => {
    expect(ScriptImporter.fromText("One.\n\n\n\n\nTwo.\n\nThree.\nFour.").body).toBe("One.\n\nTwo.\n\nThree.\nFour.");
    expect(ScriptImporter.fromText("   Indented line.   \n\tTabbed\u{00AD} line.\u{202F}").body).toBe("Indented line.\nTabbed line.");
  });

  test("hard-wrapped lines", () => {
    expect(ScriptImporter.fromText("We begin\nwith this.\n\nNext.").body).toBe("We begin with this.\n\nNext.");
    expect(ScriptImporter.fromText("Our garden has\nthree new trees.").body).toBe("Our garden has three new trees.");
    expect(ScriptImporter.fromText("Kalau ada jarum yang patah,\nJangan disimpan di dalam peti.").body)
      .toBe("Kalau ada jarum yang patah,\nJangan disimpan di dalam peti.");
    expect(ScriptImporter.fromText("It ends here.\nand starts again.").body).toBe("It ends here.\nand starts again.");
    expect(ScriptImporter.fromText("# Part one\nopening words.").body).toBe("# Part one\nopening words.");
    expect(ScriptImporter.fromText("- first point\n- second point").body).toBe("first point\nsecond point");
  });

  test("Chinese lines are never joined with spaces", () => {
    expect(ScriptImporter.fromText("我们的花园\n在学校后面").body).toBe("我们的花园\n在学校后面");
    expect(ScriptImporter.fromText("我们学习\niPad 的用法。").body).toBe("我们学习\niPad 的用法。");
  });

  test("titles", () => {
    const detached = ScriptImporter.fromText("My speech\n\nWe begin.");
    expect([detached.title, detached.body]).toEqual(["My speech", "We begin."]);
    const attached = ScriptImporter.fromText("My speech\nWe begin.");
    expect([attached.title, attached.body]).toEqual(["My speech", "My speech\nWe begin."]);
    expect(ScriptImporter.fromText("An opening.\nWe begin.").title).toBeUndefined();
    expect(ScriptImporter.fromText("An opening\n# Later\nWe begin.").title).toBe("Later");
    expect(ScriptImporter.fromText("a".repeat(61)).title).toBeUndefined();
    expect(ScriptImporter.fromText("a".repeat(60)).title?.length).toBe(60);
    expect(ScriptImporter.fromText("We begin\nwith this.\n\nNext.").title).toBeUndefined();
    expect(ScriptImporter.fromText("Good morning,\nDear friends.").title).toBeUndefined();
    const chinese = ScriptImporter.fromText("我的演讲\n\n大家好。");
    expect([chinese.title, chinese.body]).toEqual(["我的演讲", "大家好。"]);
  });

  test("dictation", () => {
    const words = [HeardWord.make("hello", undefined, 1), HeardWord.make(","), HeardWord.make("friends!", undefined, 2),
      HeardWord.make("welcome", 3.19, 4), HeardWord.make("back", 5.2)];
    const english = ScriptImporter.fromDictation(words, "en");
    expect(english.body).toBe("Hello, friends! Welcome\n\nBack");
    expect([english.language, english.title, english.warnings]).toEqual(["en", undefined, []]);
    expect(ScriptImporter.fromDictation([HeardWord.make("selamat pagi. apa khabar?")], "ms").body).toBe("Selamat pagi. Apa khabar?");
    expect(ScriptImporter.fromDictation(["你好", "，", "同學", "。"].map((text) => HeardWord.make(text)), "zh").body).toBe("你好，同學。");
    const mandarin = [HeardWord.make("我们", 0, 0.4), HeardWord.make("的", 0.4, 0.5), HeardWord.make("花园", 0.6, 1),
      HeardWord.make("很", 2.2, 2.4), HeardWord.make("美", 2.4, 2.6)];
    expect(ScriptImporter.fromDictation(mandarin, "zh").body).toBe("我们的花园\n\n很美");
    expect(ScriptImporter.fromDictation([], "en").warnings.length).toBe(1);
  });

  test("dictation from a speech source keeps confirmed words only", async () => {
    const events: TranscriptEvent[] = [
      { kind: "volatile", words: [HeardWord.make("hello")], at: 0.5 },
      { kind: "final", words: [HeardWord.make("hello", 0, 0.5), HeardWord.make("friends.", 0.6, 1)], at: 1 },
      { kind: "audioLevel", level: 0.4, at: 1.1 },
      { kind: "final", words: [HeardWord.make("we", 2.5, 2.7), HeardWord.make("begin", 2.8, 3)], at: 3 },
      { kind: "ended", at: 3.2 },
    ];
    let request: RecognitionRequest | undefined;
    const source: SpeechSource = {
      async start(started) {
        request = started;
        return new AsyncStream<TranscriptEvent>((continuation) => {
          for (const event of events) continuation.yield(event);
          continuation.finish();
        });
      },
      async stop() {},
    };
    const asked: RecognitionRequest = { language: "en", localeIdentifier: "en-SG", contextualStrings: [] };
    const draft = await ScriptImporter.fromSpeechSource(source, asked);
    expect(request).toBe(asked);
    expect(draft.body).toBe("Hello friends.\n\nWe begin");
    expect(draft.language).toBe("en");
  });

  test("languages", () => {
    expect(LanguageDetector.detect("This morning we will tell you about the garden we planted behind our school.")).toBe("en");
    expect(LanguageDetector.detect("今天我们一起来看看学校花园里的小树，听听同学们的故事。")).toBe("zh");
    expect(LanguageDetector.detect("今天我們一起來看看學校花園裡的小樹，聽聽同學們的故事。")).toBe("zh");
    expect(LanguageDetector.detect("Pada pagi ini saya ingin berkongsi cerita tentang kebun kecil di belakang sekolah kita.")).toBe("ms");
    expect(LanguageDetector.detect("Selamat pagi!")).toBeUndefined();
    expect(LanguageDetector.detect("今天我们一起看花园。")).toBeUndefined();
    expect(ScriptImporter.fromText("Terima kasih kerana sudi mendengar ucapan saya pada pagi yang indah ini.").language).toBe("ms");
  });

  test("English words that start like Malay prefixes stay English", () => {
    expect(LanguageDetector.detect("Members, mentors, medical students: remember this message. Meaningful methods matter.")).toBe("en");
    expect(LanguageDetector.detect("Membership numbers mentioned in meetings measure belonging, berries and pelicans.")).toBe("en");
    // Malay told only by its verb prefixes, with no word from the small vocabulary.
    expect(LanguageDetector.detect("Pelajar membaca buku, menulis surat, menyanyikan lagu, mengambil gambar, berjalan pulang.")).toBe("ms");
  });

  test("a title line leaves the speech even without a blank line", () => {
    const draft = ScriptImporter.fromText("Title: Tear the paper\nGood morning everyone, thank you for coming.");
    expect(draft.title).toBe("Tear the paper");
    expect(draft.body).toBe("Good morning everyone, thank you for coming.");
  });

  test("a bare title label gives no title", () => {
    const draft = ScriptImporter.fromText("TITLE:\nGood morning.");
    expect(draft.title).toBeUndefined();
    expect(draft.body).toBe("Good morning.");
  });

  test("a title label wins over a heading", () => {
    const draft = ScriptImporter.fromText("Title: Clean Water\n# Opening\nWe all need clean water.");
    expect(draft.title).toBe("Clean Water");
    expect(draft.body).toBe("# Opening\nWe all need clean water.");
  });

  test("a title line loses its label", () => {
    const draft = ScriptImporter.fromText("TITLE: TEAR THE PAPER\n\nGood morning teachers.");
    expect(draft.title).toBe("TEAR THE PAPER");
    expect(draft.body).toBe("Good morning teachers.");
  });
});
