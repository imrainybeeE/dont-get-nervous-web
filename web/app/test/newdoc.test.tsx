import { expect, test } from "vitest";
import { fileAccept, hasUnsavedWork, screenFor, workingText } from "../src/newdoc/logic.ts";
import type { ImportDraft } from "../src/data/importing.ts";

const draft: ImportDraft = { title: "Pitch", body: "Good morning.", language: "en", detectedLanguage: "en", strictness: "verbatim", warnings: [] };

test("the import's state decides the screen, falling back to the chosen step", () => {
  expect(screenFor({ status: "idle" }, "choose")).toBe("choose");
  expect(screenFor({ status: "idle" }, "write")).toBe("write");
  for (const status of ["importing", "dictating", "cancelling"] as const) expect(screenFor({ status }, "write")).toBe("working");
  for (const status of ["review", "saving"] as const) expect(screenFor({ status, draft }, "choose")).toBe("review");
  expect(screenFor({ status: "error", draft }, "choose")).toBe("review");
  expect(screenFor({ status: "error" }, "write")).toBe("write");
  expect(screenFor({ status: "importing", source: "text" }, "write"), "typed text skips the reading screen").toBe("write");
  expect(screenFor({ status: "importing", source: "file" }, "choose")).toBe("working");
  expect(screenFor({ status: "saved" }, "write"), "Skip stays on the page while it opens").toBe("write");
});

test("closing asks first only when something would be lost", () => {
  expect(hasUnsavedWork({ status: "idle" }, "choose", "")).toBe(false);
  expect(hasUnsavedWork({ status: "idle" }, "write", "  ")).toBe(false);
  expect(hasUnsavedWork({ status: "idle" }, "write", "Good morning")).toBe(true);
  expect(hasUnsavedWork({ status: "importing" }, "choose", "")).toBe(true);
  expect(hasUnsavedWork({ status: "dictating" }, "choose", "")).toBe(true);
  expect(hasUnsavedWork({ status: "review", draft }, "choose", "")).toBe(true);
  expect(hasUnsavedWork({ status: "error", draft }, "choose", "")).toBe(true);
  expect(hasUnsavedWork({ status: "error" }, "choose", "")).toBe(false);
});

test("the file picker offers every format the importer reads", () => {
  for (const type of [".txt", ".md", ".docx", ".rtf", ".html", ".pdf", "application/pdf"]) expect(fileAccept.split(",")).toContain(type);
});

test("working lines say what is happening", () => {
  expect(workingText({ status: "importing", source: "file" })).toBe("Reading your file…");
  expect(workingText({ status: "importing", source: "photos", progress: { completed: 1, total: 3 } })).toBe("Reading photo 2 of 3");
  expect(workingText({ status: "importing", source: "photos", progress: { completed: 0, total: 1 } })).toBe("Reading your photo…");
  expect(workingText({ status: "dictating", source: "dictation" })).toBe("Listening. Read your script out loud.");
  expect(workingText({ status: "cancelling", source: "file" })).toBe("Stopping…");
});
