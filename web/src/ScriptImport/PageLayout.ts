/** A rectangle with a positive width and height. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A line of text on a page, from a photo or a PDF. The box's origin is at the bottom left. */
export interface PageLine {
  text: string;
  box: Rect;
  /** How sure OCR was of the text; 1 for text that was typed. */
  confidence: number;
}

export const PageLine = {
  make(text: string, box: Rect, confidence = 1): PageLine {
    return { text, box, confidence };
  },
};

export const PageLayout = {
  /** Pages give no paragraph marks, so a gap of more than 1.5 line heights starts a new paragraph. */
  paragraphs(lines: PageLine[]): string {
    const heights = lines.map((line) => line.box.height).sort((a, b) => a - b);
    const medianHeight = heights[Math.floor(heights.length / 2)] ?? 0;
    let text = "";
    let previous: Rect | undefined;
    for (const line of lines) {
      if (previous) text += previous.y - (line.box.y + line.box.height) > medianHeight * 1.5 ? "\n\n" : "\n";
      text += line.text;
      previous = line.box;
    }
    return text;
  },
};
