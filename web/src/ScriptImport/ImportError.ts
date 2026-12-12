// Import errors, apart from ScriptImporter.ts so the app can tell them apart without loading the importer.
export type ImportErrorReason =
  | { kind: "unsupported"; message: string }
  | { kind: "unreadable"; message: string }
  | { kind: "empty" };

export class ImportError extends Error {
  readonly reason: ImportErrorReason;

  constructor(reason: ImportErrorReason) {
    super(ImportError.describe(reason));
    this.name = "ImportError";
    this.reason = reason;
  }

  static unsupported(message: string): ImportError {
    return new ImportError({ kind: "unsupported", message });
  }

  static unreadable(message: string): ImportError {
    return new ImportError({ kind: "unreadable", message });
  }

  static empty(): ImportError {
    return new ImportError({ kind: "empty" });
  }

  private static describe(reason: ImportErrorReason): string {
    switch (reason.kind) {
      case "unsupported":
      case "unreadable":
        return reason.message;
      case "empty":
        return "No script text was found.";
    }
  }
}
