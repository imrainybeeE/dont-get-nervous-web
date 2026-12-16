import { createElement } from "react";
import { render } from "preact";
import { afterEach, expect, test } from "vitest";
import { TextArea } from "../../app/src/components/TextArea.tsx";
import { TextField } from "../../app/src/components/TextField.tsx";

const host = document.body.appendChild(document.createElement("div"));
const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
afterEach(() => render(null, host));

// A page honours only its first autofocus, so a field that appears in a step later must focus itself.
const field = (name: string, label: string) => name === "text area"
  ? createElement(TextArea, { label, autoFocus: true }) : createElement(TextField, { label, autoFocus: true });
for (const name of ["text area", "text field"]) test(`a ${name} that appears with autoFocus takes the cursor`, async () => {
  const button = host.appendChild(document.createElement("button"));
  button.focus();
  await frame();
  render(field(name, "first"), host);
  await frame();
  render(null, host);
  button.focus();
  render(field(name, "Your script"), host);
  await frame();
  expect(document.activeElement?.closest(".dgn-field")?.querySelector("label")?.textContent).toBe("Your script");
});
