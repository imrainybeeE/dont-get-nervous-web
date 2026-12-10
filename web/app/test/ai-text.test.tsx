import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { AiInline, AiText } from "../src/components/AiText.tsx";

const html = (text: string) => renderToStaticMarkup(<AiText text={text}/>);

test("bold and italic show as emphasis, not stars", () => {
  expect(html("Say it **slowly** and *clearly*.")).toBe("<p>Say it <b>slowly</b> and <i>clearly</i>.</p>");
  expect(html("__Breathe__ then _pause_.")).toBe("<p><b>Breathe</b> then <i>pause</i>.</p>");
  expect(html("**Try *this* line**")).toBe("<p><b>Try <i>this</i> line</b></p>");
});

test("paragraphs split on blank lines, and single line breaks stay", () => {
  expect(html("One.\nTwo.\n\nThree.")).toBe("<p>One.<br/>Two.</p><p>Three.</p>");
});

test("bulleted and numbered lines become lists", () => {
  expect(html("Next:\n- open\n* middle\n• close")).toBe("<p>Next:</p><ul><li>open</li><li>middle</li><li>close</li></ul>");
  expect(html("1. Read it\n2. Say it")).toBe("<ol><li>Read it</li><li>Say it</li></ol>");
  expect(html("3. Third\n4. Fourth")).toBe('<ol start="3"><li>Third</li><li>Fourth</li></ol>');
});

test("quoted lines become a quote, without the marker", () => {
  expect(html("Say it like this:\n\n> Try slow\n> then fast")).toBe("<p>Say it like this:</p><blockquote>Try slow<br/>then fast</blockquote>");
});

test("headings are bold paragraphs and code is plain text", () => {
  expect(html("## Your opening\nUse `S1` words")).toBe("<p><b>Your opening</b></p><p>Use S1 words</p>");
});

test("half-streamed markers stay literal until they close", () => {
  expect(html("Say it **slow")).toBe("<p>Say it **slow</p>");
  expect(html("Say it **slow**")).toBe("<p>Say it <b>slow</b></p>");
  expect(html("Try *this")).toBe("<p>Try *this</p>");
  expect(html("Use `code")).toBe("<p>Use `code</p>");
});

test("everything else is literal text, never markup", () => {
  expect(html("2 * 3 * 4 and snake_case_name")).toBe("<p>2 * 3 * 4 and snake_case_name</p>");
  expect(html("<script>alert(1)</script> & [link](http://x)")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; [link](http://x)</p>");
});

test("inline text in a heading keeps emphasis without blocks", () => {
  expect(renderToStaticMarkup(<h1><AiInline text={"Why **plastic**?\n- not a list"}/></h1>)).toBe("<h1>Why <b>plastic</b>?<br/>- not a list</h1>");
});
